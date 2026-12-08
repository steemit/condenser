import xmldom from '@xmldom/xmldom';
import tt from 'counterpart';
import linksRe, { any as linksAny } from 'app/utils/Links';
import { validate_account_name } from 'app/utils/ChainValidation';
import { proxifyImageUrl } from 'app/utils/ProxifyUrl';
import * as Phishing from 'app/utils/Phishing';

export const getPhishingWarningMessage = () => tt('g.phishy_message');
export const getExternalLinkWarningMessage = () =>
    tt('g.external_link_message');
export const getInternalImageMessage = () => tt('g.internal_image_message');

const noop = () => {};
// User-supplied markdown is expected to be malformed HTML; keep parsing.
// NOTE: @xmldom/xmldom 0.8 consumes the `errorHandler` object (the 0.9+
// line replaced it with an `onError` callback).
const DOMParser = new xmldom.DOMParser({
    errorHandler: { warning: noop, error: noop, fatalError: noop },
});
const XMLSerializer = new xmldom.XMLSerializer();

// Parse an HTML fragment and return its root element. xmldom returns a
// Document, and a Document node cannot be inserted into another tree.
const parseFragment = fragment =>
    DOMParser.parseFromString(fragment, 'text/html').documentElement;

/**
 * Functions performed by HTMLReady
 *
 * State reporting
 *  - hashtags: collect all #tags in content
 *  - usertags: collect all @mentions in content
 *  - htmltags: collect all html <tags> used (for validation)
 *  - images: collect all image URLs in content
 *  - links: collect all href URLs in content
 *
 * Mutations
 *  - link()
 *    - ensure all <a> href's begin with a protocol. prepend https:// otherwise.
 *  - iframe()
 *    - wrap all <iframe>s in <div class="videoWrapper"> for responsive sizing
 *  - img()
 *    - convert any <img> src IPFS prefixes to standard URL
 *    - change relative protocol to https://
 *  - linkifyNode()
 *    - scans text content to be turned into rich content
 *    - embedYouTubeNode()
 *      - identify plain youtube URLs and prep them for "rich embed"
 *    - linkify()
 *      - scan text for:
 *        - #tags, convert to <a> links
 *        - @mentions, convert to <a> links
 *        - naked URLs
 *          - if img URL, normalize URL and convert to <img> tag
 *          - otherwise, normalize URL and convert to <a> link
 *  - proxifyImages()
 *    - prepend proxy URL to any non-local <img> src's
 *
 * We could implement 2 levels of HTML mutation for maximum reuse:
 *  1. Normalization of HTML - non-proprietary, pre-rendering cleanup/normalization
 *    - (state reporting done at this level)
 *    - normalize URL protocols
 *    - convert naked URLs to images/links
 *    - convert embeddable URLs to <iframe>s
 *    - basic sanitization?
 *  2. Steemit.com Rendering - add in proprietary Steemit.com functions/links
 *    - convert <iframe>s to custom objects
 *    - linkify #tags and @mentions
 *    - proxify images
 *
 * TODO:
 *  - change ipfsPrefix(url) to normalizeUrl(url)
 *    - rewrite IPFS prefixes to valid URLs
 *    - schema normalization
 *    - gracefully handle protocols like ftp, mailto
 */

/** Split the HTML on top-level elements. This allows react to compare separately, preventing excessive re-rendering.
 * Used in MarkdownViewer.jsx
 */
// export function sectionHtml (html) {
//   const doc = DOMParser.parseFromString(html, 'text/html')
//   const sections = Array(...doc.childNodes).map(child => XMLSerializer.serializeToString(child))
//   return sections
// }

/** Embed videos, link mentions and hashtags, etc...
    If hideImages and mutate is set to true all images will be replaced
    by <pre> elements containing just the image url.
*/
export default function(
    html,
    { mutate = true, hideImages = false, isProxifyImages = false } = {}
) {
    const state = { mutate };
    state.hashtags = new Set();
    state.usertags = new Set();
    state.htmltags = new Set();
    state.images = new Set();
    state.links = new Set();
    try {
        // Callers such as extractImageLink pass rendered markdown that is
        // NOT wrapped in a root element (multiple top-level blocks).
        // @xmldom/xmldom only accepts a single root element, so fragment
        // input is parsed inside a synthetic <html> root and unwrapped
        // again on serialization; already-wrapped input passes through.
        const prepared = preprocessHtml(html);
        const hadWrapper = /^\s*<html[\s>]/i.test(prepared);
        const source = hadWrapper ? prepared : `<html>${prepared}</html>`;
        const doc = DOMParser.parseFromString(source, 'text/html');
        // Synthetic <html> is parse scaffolding only. Walking from `doc`
        // would record `html` in htmltags and fail Markdown-mode post
        // validation ("Please remove ... <html>"). A real user-supplied
        // <html> root still matches hadWrapper, so it is collected.
        const traverseRoot =
            hadWrapper || !doc.documentElement ? doc : doc.documentElement;
        traverse(traverseRoot, state);
        if (mutate) {
            if (hideImages) {
                for (const image of Array.from(
                    doc.getElementsByTagName('img')
                )) {
                    const pre = doc.createElement('pre');
                    pre.setAttribute('class', 'image-url-only');
                    pre.appendChild(
                        doc.createTextNode(image.getAttribute('src'))
                    );
                    image.parentNode.replaceChild(pre, image);
                }
            } else {
                // Historical note: `isProxifyImages` is used by some callers to disable
                // proxying/transforms. Even then, we still want to strip legacy proxy shells
                // like `https://{imagehoster}/{dims}/https://...` so environments reading
                // cross-env chain data don't accidentally keep a wrong proxy prefix.
                if (isProxifyImages) stripLegacyProxyImages(doc);
                else proxifyImages(doc);
            }
        }
        // console.log('state', state)
        if (!mutate) return state;
        return {
            html: doc ? serializeDoc(doc, hadWrapper) : '',
            ...state,
        };
    } catch (error) {
        // xmldom error is bad
        console.error(
            'rendering error',
            JSON.stringify({ error: error.message, html })
        );
        // Keep the state collections in the failure path: callers using
        // mutate:false (e.g. extractImageLink) read rtags.images directly.
        return { html: '', ...state };
    }
}

function preprocessHtml(html) {
    // Replacing 3Speak Image/Anchor tag with an embedded player
    html = embedThreeSpeakNode(html);

    return html;
}

// Serialize a parsed document. Input that arrived without an <html> root
// was parsed inside a synthetic one; unwrap it so the output shape matches
// the input shape (HtmlReady used to pass fragments through unchanged).
function serializeDoc(doc, hadWrapper) {
    if (hadWrapper) return XMLSerializer.serializeToString(doc);
    const root = doc.documentElement;
    if (!root) return XMLSerializer.serializeToString(doc);
    let out = '';
    Array.prototype.slice.call(root.childNodes).forEach(node => {
        out += XMLSerializer.serializeToString(node);
    });
    return out;
}
function detectImageLinksOrLinkify(textNode, state) {
    const imageRegex = /(https?:\/\/\S+\.(?:jpg|jpeg|png|gif)(?:\?[^\s]*)?)/gi;
    const match = textNode.data.match(imageRegex);

    if (match) {
        // Build every replacement into a fragment and swap the text node out
        // once. Replacing inside the loop detaches textNode after the first
        // iteration, so a second image URL would crash on
        // `null.parentNode.replaceChild` (#4078). The fragment also keeps the
        // text before/between/after the URLs, which the old single-node
        // replacement dropped.
        const doc = textNode.ownerDocument;
        const fragment = doc.createDocumentFragment();

        let cursor = 0;
        match.forEach(url => {
            const index = textNode.data.indexOf(url, cursor);
            const plain = textNode.data.slice(cursor, index);
            if (plain) fragment.appendChild(doc.createTextNode(plain));

            const linkURL = proxifyImageUrl(url, '0x0');

            const imgElement = doc.createElement('img');
            imgElement.setAttribute('src', linkURL);

            const anchorElement = doc.createElement('a');
            anchorElement.setAttribute('href', linkURL);
            anchorElement.appendChild(imgElement);
            fragment.appendChild(anchorElement);

            link(state, anchorElement);
            img(state, imgElement);

            cursor = index + url.length;
        });

        const tail = textNode.data.slice(cursor);
        if (tail) fragment.appendChild(doc.createTextNode(tail));

        textNode.parentNode.replaceChild(fragment, textNode);
    } else {
        linkifyNode(textNode, state);
    }
}

function traverse(node, state, depth = 0) {
    if (!node || !node.childNodes) return;
    Array(...node.childNodes).forEach(child => {
        // console.log(depth, 'child.tag,data', child.tagName, child.data)
        const tag = child.tagName ? child.tagName.toLowerCase() : null;
        if (tag) state.htmltags.add(tag);

        if (tag === 'img') img(state, child);
        else if (tag === 'iframe') iframe(state, child);
        else if (tag === 'a') link(state, child);
        else if (child.nodeName === '#text')
            detectImageLinksOrLinkify(child, state);

        traverse(child, state, depth + 1);
    });
}

function link(state, child) {
    const url = child.getAttribute('href');
    if (url) {
        if (
            state.mutate &&
            child.textContent &&
            child.textContent.trim() === 'IPFS Video'
        ) {
            let cidPath = url.trim();
            // Limpieza segura de prefijos
            cidPath = cidPath.replace(/^ipfs:\/\//i, '');
            cidPath = cidPath.replace(/^\/?ipfs\//i, '');
            cidPath = cidPath.replace(/^https?:\/\/[^\/]+\/ipfs\//i, '');

            const parts = cidPath.split('/');
            const cid = parts[0];
            const path = parts.slice(1).join('/');

            const isCIDv0 = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid);
            const isCIDv1 = /^b[a-z2-7]{58}$/.test(cid);

            if (isCIDv0 || isCIDv1) {
                const embedId = cid + (path ? '/' + path : '');
                const embedText = `~~~ embed:${embedId} ipfs ~~~`;
                const textNode = child.ownerDocument.createTextNode(embedText);
                child.parentNode.replaceChild(textNode, child);
                return;
            }
        }

        state.links.add(url);
        if (state.mutate) {
            // If this link is not relative, http, https, steem or esteem -- add https.
            if (
                !/^((#)|(\/(?!\/))|(((steem|esteem|https?):)?\/\/))/.test(url)
            ) {
                child.setAttribute('href', 'https://' + url);
            }

            // Unlink potential phishing attempts
            if (
                (url.indexOf('#') !== 0 && // Allow in-page links
                    (child.textContent.match(/(www\.)?steemit\.com/i) &&
                        !url.match(
                            /https?:\/\/(.*@)?(www\.)?steemit\.com/i
                        ))) ||
                Phishing.looksPhishy(url)
            ) {
                const phishyDiv = child.ownerDocument.createElement('div');
                phishyDiv.textContent = `${child.textContent} / ${url}`;
                phishyDiv.setAttribute('title', getPhishingWarningMessage());
                phishyDiv.setAttribute('class', 'phishy');
                child.parentNode.replaceChild(phishyDiv, child);
            }
        }
    }
}

// wrap iframes in div.videoWrapper to control size/aspect ratio
function iframe(state, child) {
    const url = child.getAttribute('src');
    if (url) {
        const { images, links } = state;
        const yt = youTubeId(url);
        if (yt && images && links) {
            links.add(yt.url);
            images.add('https://img.youtube.com/vi/' + yt.id + '/0.jpg');
        }
    }

    const { mutate } = state;
    if (!mutate) return;

    const tag = child.parentNode.tagName
        ? child.parentNode.tagName.toLowerCase()
        : child.parentNode.tagName;
    if (
        tag == 'div' &&
        child.parentNode.getAttribute('class') == 'videoWrapper'
    )
        return;
    const html = XMLSerializer.serializeToString(child);
    child.parentNode.replaceChild(
        parseFragment(`<div class="videoWrapper">${html}</div>`),
        child
    );
}

function img(state, child) {
    const url = child.getAttribute('src');
    if (url) {
        state.images.add(url);
        if (state.mutate) {
            let url2 = ipfsPrefix(url);
            if (/^\/\//.test(url2)) {
                // Change relative protocol imgs to https
                url2 = 'https:' + url2;
            }
            if (url2 !== url) {
                child.setAttribute('src', url2);
            }
        }
    }
    if (child.parentNode && child.parentNode.nodeName.toLowerCase() !== 'a') {
        child.parentNode.replaceChild(
            parseFragment(
                `<a href="` +
                    proxifyImageUrl(url, '0x0/') +
                    `" target="_blank">${child}</a>`
            ),
            child
        );
    }
}

// For all img elements with non-local URLs, prepend the proxy URL (e.g. `https://img0.steemit.com/0x0/`)
function proxifyImages(doc) {
    if (!doc) return;
    [...doc.getElementsByTagName('img')].forEach(node => {
        const url = node.getAttribute('src');
        if (!linksRe.local.test(url))
            node.setAttribute('src', proxifyImageUrl(url, true));
    });
}

// Strip legacy proxy wrappers but do not add any new proxy/transform prefix.
function stripLegacyProxyImages(doc) {
    if (!doc) return;
    [...doc.getElementsByTagName('img')].forEach(node => {
        const url = node.getAttribute('src');
        if (!url) return;
        if (!linksRe.local.test(url))
            node.setAttribute('src', proxifyImageUrl(url, false));
    });
}

function linkifyNode(child, state) {
    try {
        const tag = child.parentNode.tagName
            ? child.parentNode.tagName.toLowerCase()
            : child.parentNode.tagName;
        if (tag === 'code') return;
        if (tag === 'a') return;

        const { mutate } = state;
        if (!child.data) return;
        child = embedYouTubeNode(child, state.links, state.images);
        child = embedVimeoNode(child, state.links, state.images);
        child = embedTwitchNode(child, state.links, state.images);
        child = embedDTubeNode(child, state.links, state.images);
        child = embedThreeSpeakNode(child, state.links, state.images);

        const data = XMLSerializer.serializeToString(child);
        const content = linkify(
            data,
            state.mutate,
            state.hashtags,
            state.usertags,
            state.images,
            state.links
        );
        if (mutate && content !== data) {
            const newChild = parseFragment(`<span>${content}</span>`);
            child.parentNode.replaceChild(newChild, child);
            return newChild;
        }
    } catch (error) {
        console.error('linkify_error', error);
    }
}

function linkify(content, mutate, hashtags, usertags, images, links) {
    // hashtag
    content = content.replace(/(^|\s)(#[-a-z\d]+)/gi, tag => {
        if (/#[\d]+$/.test(tag)) return tag; // Don't allow numbers to be tags
        const space = /^\s/.test(tag) ? tag[0] : '';
        const tag2 = tag.trim().substring(1);
        const tagLower = tag2.toLowerCase();
        if (hashtags) hashtags.add(tagLower);
        if (!mutate) return tag;
        return space + `<a href="/trending/${tagLower}">${tag}</a>`;
    });

    // usertag (mention)
    // Cribbed from https://github.com/twitter/twitter-text/blob/v1.14.7/js/twitter-text.js#L90
    content = content.replace(
        /(^|[^a-zA-Z0-9_!#$%&*@＠\/]|(^|[^a-zA-Z0-9_+~.-\/#]))[@＠]([a-z][-\.a-z\d]+[a-z\d])/gi,
        (match, preceeding1, preceeding2, user) => {
            const userLower = user.toLowerCase();
            const valid = validate_account_name(userLower) == null;

            if (valid && usertags) usertags.add(userLower);

            const preceedings = (preceeding1 || '') + (preceeding2 || ''); // include the preceeding matches if they exist

            if (!mutate) return `${preceedings}${user}`;

            return valid
                ? `${preceedings}<a href="/@${userLower}">@${user}</a>`
                : `${preceedings}@${user}`;
        }
    );

    content = content.replace(linksAny('gi'), ln => {
        if (linksRe.image.test(ln)) {
            if (images) images.add(ln);
            return `<img src="${ipfsPrefix(ln)}" />`;
        }

        // do not linkify .exe or .zip urls
        if (/\.(zip|exe)$/i.test(ln)) return ln;

        // do not linkify phishy links
        if (Phishing.looksPhishy(ln))
            return `<div title='${getPhishingWarningMessage()}' class='phishy'>${
                ln
            }</div>`;

        if (links) links.add(ln);
        return `<a href="${ipfsPrefix(ln)}">${ln}</a>`;
    });
    return content;
}

function embedYouTubeNode(child, links, images) {
    try {
        const data = child.data;
        const yt = youTubeId(data);
        if (!yt) return child;

        if (yt.startTime) {
            child.data = data.replace(
                yt.url,
                `~~~ embed:${yt.id} youtube ${yt.startTime} ~~~`
            );
        } else {
            child.data = data.replace(yt.url, `~~~ embed:${yt.id} youtube ~~~`);
        }

        if (links) links.add(yt.url);
        if (images) images.add(yt.thumbnail);
    } catch (error) {
        console.error('yt_node', error);
    }
    return child;
}

/** @return {id, url} or <b>null</b> */
function youTubeId(data) {
    if (!data) return null;

    const m1 = data.match(linksRe.youTube);
    const url = m1 ? m1[0] : null;
    if (!url) return null;

    const m2 = url.match(linksRe.youTubeId);
    const id = m2 && m2.length >= 2 ? m2[1] : null;
    if (!id) return null;

    const startTime = url.match(/t=(\d+)s?/);

    return {
        id,
        url,
        startTime: startTime ? startTime[1] : 0,
        thumbnail: 'https://img.youtube.com/vi/' + id + '/0.jpg',
    };
}

/** @return {id, url} or <b>null</b> */
function getThreeSpeakId(data) {
    if (!data) return null;

    const match = data.match(linksRe.threespeak);
    const url = match ? match[0] : null;
    if (!url) return null;
    const fullId = match[1];
    const id = fullId.split('/').pop();

    return {
        id,
        fullId,
        url,
        thumbnail: `https://img.3speakcontent.online/${id}/post.png`,
    };
}

function embedThreeSpeakNode(child, links, images) {
    try {
        if (typeof child === 'string') {
            // If typeof child is a string, this means we are trying to process the HTML
            // to replace the image/anchor tag created by 3Speak dApp
            const threespeakId = getThreeSpeakId(child);
            if (threespeakId) {
                child = child.replace(
                    linksRe.threespeakImageLink,
                    `~~~ embed:${threespeakId.fullId} threespeak ~~~`
                );
            }
        } else {
            // If child is not a string, we are processing plain text
            // to replace a bare URL
            const data = child.data;
            const threespeakId = getThreeSpeakId(data);
            if (!threespeakId) return child;

            child.data = data.replace(
                threespeakId.url,
                `~~~ embed:${threespeakId.fullId} threespeak ~~~`
            );

            if (links) links.add(threespeakId.url);
            if (images) images.add(threespeakId.thumbnail);
        }
    } catch (error) {
        console.log(error);
    }

    return child;
}

function embedVimeoNode(child, links /*images*/) {
    try {
        const data = child.data;
        const vimeo = vimeoId(data);
        if (!vimeo) return child;

        const vimeoRegex = new RegExp(`${vimeo.url}(#t=${vimeo.startTime}s?)?`);
        if (vimeo.startTime > 0) {
            child.data = data.replace(
                vimeoRegex,
                `~~~ embed:${vimeo.id} vimeo ${vimeo.startTime} ~~~`
            );
        } else {
            child.data = data.replace(
                vimeoRegex,
                `~~~ embed:${vimeo.id} vimeo ~~~`
            );
        }

        if (links) links.add(vimeo.canonical);
        // if(images) images.add(vimeo.thumbnail) // not available
    } catch (error) {
        console.error('vimeo_embed', error);
    }
    return child;
}

function vimeoId(data) {
    if (!data) return null;
    const m = data.match(linksRe.vimeo);
    if (!m || m.length < 2) return null;

    const startTime = m.input.match(/t=(\d+)s?/);

    return {
        id: m[1],
        url: m[0],
        startTime: startTime ? startTime[1] : 0,
        canonical: `https://player.vimeo.com/video/${m[1]}`,
        // thumbnail: requires a callback - http://stackoverflow.com/questions/1361149/get-img-thumbnails-from-vimeo
    };
}

function embedTwitchNode(child, links /*images*/) {
    try {
        const data = child.data;
        const twitch = twitchId(data);
        if (!twitch) return child;

        child.data = data.replace(
            twitch.url,
            `~~~ embed:${twitch.id} twitch ~~~`
        );

        if (links) links.add(twitch.canonical);
    } catch (error) {
        console.error('twitch_error', error);
    }
    return child;
}

function twitchId(data) {
    if (!data) return null;
    const m = data.match(linksRe.twitch);
    if (!m || m.length < 3) return null;

    return {
        id: m[1] === `videos` ? `?video=${m[2]}` : `?channel=${m[2]}`,
        url: m[0],
        canonical:
            m[1] === `videos`
                ? `https://player.twitch.tv/?video=${m[2]}`
                : `https://player.twitch.tv/?channel=${m[2]}`,
    };
}

function embedDTubeNode(child, links /*images*/) {
    try {
        const data = child.data;
        const dtube = dtubeId(data);
        if (!dtube) return child;

        child.data = data.replace(dtube.url, `~~~ embed:${dtube.id} dtube ~~~`);

        if (links) links.add(dtube.canonical);
    } catch (error) {
        console.error('dtube_embed', error);
    }
    return child;
}

function dtubeId(data) {
    if (!data) return null;
    const m = data.match(linksRe.dtube);
    if (!m || m.length < 2) return null;

    return {
        id: m[1],
        url: m[0],
        canonical: `https://emb.d.tube/#!/${m[1]}`,
    };
}

function ipfsPrefix(url) {
    if ($STM_Config.ipfs_prefix) {
        // Convert //ipfs/xxx  or /ipfs/xxx  into  https://steemit.com/ipfs/xxxxx
        if (/^\/?\/ipfs\//.test(url)) {
            const slash = url.charAt(1) === '/' ? 1 : 0;
            url = url.substring(slash + '/ipfs/'.length); // start with only 1 /
            return $STM_Config.ipfs_prefix + '/' + url;
        }
    }
    return url;
}
