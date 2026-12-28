/**
 * Steem API Client
 * Server-side Steem API client using @steemit/steem-js
 * This should only be used in server-side code (API routes, Server Components)
 */

// Import steem object directly as a named export
import { steem, type Api } from '@steemit/steem-js';
import { getCacheGeneration } from '@/lib/cache/redis';
import { withCache, type WithCacheResult } from '@/lib/cache/server-cache';
import {
  applyDiscussionOverlays,
  applyVoteOverlayToPosts,
  applyProfileOverlay,
  type PostLike,
  type ProfileLike,
} from '@/lib/steem/pending-overlay';

/**
 * Narrowed view of the SDK Api surface this client uses.
 *
 * Members the Api class already declares — setOptions(ApiOptions) and
 * getAccountsAsync(Promise<ExtendedAccount[]>) — are borrowed verbatim from
 * the SDK type via Pick. The rest of the view covers the four real gaps in
 * the steem-js 1.x d.ts:
 *
 * 1. call() declares `params: unknown[]`, but bridge/appbase methods take a
 *    params OBJECT (the runtime forwards the value verbatim either way).
 * 2. getFollowingAsync is generated at runtime from the RPC methods
 *    registry (follow_api.get_following) and only reaches TypeScript
 *    through the Api index signature as `unknown`.
 * 3. getDynamicGlobalPropertiesAsync is registry-generated too; the Api
 *    class re-exposes only the four getAccounts* members of
 *    ApiMethodSignatures, so it is also `unknown` through the index
 *    signature despite being declared in that interface.
 * 4. signedCallAsync declares `params: unknown[]` as well, while the
 *    conveyor methods take a named object.
 *
 * The widening assertion introduces no runtime indirection (same object
 * reference). Pinned by __tests__/lib/steem/sdk-surface.test.ts.
 */
type ApiView = Pick<Api, 'setOptions' | 'getAccountsAsync'> & {
  call(
    method: string,
    params: unknown,
    callback: (err: unknown, data: unknown) => void
  ): void;
  getDynamicGlobalPropertiesAsync(): Promise<unknown>;
  getFollowingAsync(
    account: string,
    start: string,
    type: string,
    limit: number
  ): Promise<unknown[]>;
  signedCallAsync(
    method: string,
    params: unknown,
    account: string,
    key: string
  ): Promise<unknown>;
};

const api = steem.api as unknown as ApiView;

// Initialize Steem API configuration
let isInitialized = false;

/**
 * Cache TTLs (seconds). These are initial values — tune after observing real
 * freshness requirements in production. `ttl` is the fresh window; `staleTtl`
 * is the grace window during which stale data may be served on RPC failure.
 *
 * Personalised endpoints (posts/post/profile/comments/followers) are cached
 * ONLY when no observer is present (anonymous traffic). A logged-in observer
 * bypasses Redis entirely to avoid leaking one user's vote/follow state to
 * another. See the isAnonymous guard at each call site.
 */
const CACHE_TTL = {
  // Global / non-personalised data
  dynamicGlobalProperties: { ttl: 3, staleTtl: 30 },
  communities: { ttl: 600, staleTtl: 1800 },
  communityRoles: { ttl: 600, staleTtl: 1800 },
  communityNotifications: { ttl: 30, staleTtl: 300 },
  // Personalised — cached for anonymous traffic only
  posts: { ttl: 3, staleTtl: 300 },
  post: { ttl: 30, staleTtl: 600 },
  profile: { ttl: 30, staleTtl: 300 },
  followers: { ttl: 30, staleTtl: 300 },
  community: { ttl: 30, staleTtl: 300 },
} as const;

/** Extract the bare data value from a WithCacheResult wrapper. */
function unwrap<T>(result: WithCacheResult<T>): T {
  return result.data;
}

export function initializeSteemApi() {
  if (isInitialized) return;

  // Use unified environment variable for Steem API URL
  const steemdUrl = process.env.STEEM_API_URL || 'https://api.steemit.com';
  const useAppbase = process.env.STEEMD_USE_APPBASE === 'true';
  const chainId = process.env.CHAIN_ID || '0000000000000000000000000000000000000000000000000000000000000000';
  const addressPrefix = process.env.ADDRESS_PREFIX || 'STM';

  api.setOptions({
    url: steemdUrl,
    retry: {
      retries: 10,
      factor: 5,
      minTimeout: 50,
      maxTimeout: 60 * 1000,
      randomize: true,
    },
    useAppbaseApi: useAppbase,
    address_prefix: addressPrefix,
    chain_id: chainId,
  });

  isInitialized = true;
}

/**
 * Call Steem API bridge method
 * Similar to legacy callBridge function
 */
export async function callBridge<T = unknown>(method: string, params: unknown, pre = 'bridge.'): Promise<T> {
  initializeSteemApi();

  return new Promise<T>((resolve, reject) => {
    api.call(pre + method, params, (err: unknown, data: unknown) => {
      if (err) {
        console.error('Steem API call error:', {
          method: pre + method,
          params,
          error: err,
        });
        reject(err);
      } else {
        resolve(data as T);
      }
    });
  });
}

/**
 * Generic Steem API call helper for non-bridge methods.
 * Keeps compatibility with API routes that call raw method names.
 */
export async function callSteemApi<T = unknown>(method: string, params: unknown): Promise<T> {
  initializeSteemApi();

  return new Promise<T>((resolve, reject) => {
    api.call(method, params, (err: unknown, data: unknown) => {
      if (err) {
        console.error('Steem API call error:', {
          method,
          params,
          error: err,
        });
        reject(err);
      } else {
        resolve(data as T);
      }
    });
  });
}

/**
 * Probe the Steem node health by fetching dynamic global properties.
 * Used by /api/health to populate the shared health entry. Returns a result
 * object rather than throwing so callers can record the failure reason.
 *
 * IMPORTANT: this must bypass the cache and hit the RPC directly. The probe's
 * entire purpose is to detect a node outage *now*; going through the cached
 * getDynamicGlobalProperties() would return a fresh-window value and mask the
 * very failure we are trying to observe.
 */
export async function checkSteemNodeHealth(): Promise<{
  healthy: boolean;
  blockNumber?: number;
  latency?: number;
  error?: string;
}> {
  try {
    const start = Date.now();
    initializeSteemApi();
    const props = (await api.getDynamicGlobalPropertiesAsync()) as {
      head_block_number?: number;
    };
    const latency = Date.now() - start;
    return {
      healthy: true,
      blockNumber: props?.head_block_number,
      latency,
    };
  } catch (error) {
    return { healthy: false, error: (error as Error).message };
  }
}

/**
 * Get ranked posts
 */
export async function getRankedPosts(params: {
  sort: string;
  tag?: string;
  start_author?: string;
  start_permlink?: string;
  limit?: number;
  observer?: string;
}): Promise<unknown[]> {
  const useCache = !params.observer && !params.start_author;
  if (!useCache) {
    const posts = await callBridge<unknown[]>('get_ranked_posts', params);
    return applyVoteOverlayToPosts(posts as PostLike[]);
  }

  // Default 20 mirrors the posts route's fallback (app/api/steem/posts/route.ts:17).
  const key = `steem:posts:ranked:${params.sort}:${params.tag || ''}:${params.limit || 20}`;
  const result = await withCache(key, CACHE_TTL.posts.ttl, CACHE_TTL.posts.staleTtl, () =>
    callBridge<unknown[]>('get_ranked_posts', params)
  );
  // Overlay merges happen AFTER the cache read and are never written back,
  // so cached entries always hold pure chain data.
  return applyVoteOverlayToPosts(unwrap(result) as PostLike[]);
}

/**
 * Get account posts
 */
export async function getAccountPosts(params: {
  sort: string;
  account: string;
  start_author?: string;
  start_permlink?: string;
  limit?: number;
  observer?: string;
}): Promise<unknown[]> {
  const useCache = !params.observer && !params.start_author;
  if (!useCache) {
    const posts = await callBridge<unknown[]>('get_account_posts', params);
    return applyVoteOverlayToPosts(posts as PostLike[]);
  }

  // Default 20 mirrors the posts route's fallback (app/api/steem/posts/route.ts:17).
  const key = `steem:posts:account:${params.account}:${params.sort}:${params.limit || 20}`;
  const result = await withCache(key, CACHE_TTL.posts.ttl, CACHE_TTL.posts.staleTtl, () =>
    callBridge<unknown[]>('get_account_posts', params)
  );
  return applyVoteOverlayToPosts(unwrap(result) as PostLike[]);
}

/**
 * Get discussion (post with comments)
 *
 * Cached unconditionally. This is safe because the bridge `get_discussion`
 * call is public-read-only and carries no `observer`: the result contains
 * `active_votes` (public) but no per-observer fields (e.g. "have I voted"),
 * so serving one user's cached copy to another cannot leak personal state.
 * If this ever changes to pass an observer, the cache must be gated like
 * getRankedPosts/getProfile (bypass when observer is present).
 */
export async function getDiscussion(params: {
  author: string;
  permlink: string;
}): Promise<unknown> {
  const key = `steem:post:${params.author}:${params.permlink}`;
  const result = await withCache(key, CACHE_TTL.post.ttl, CACHE_TTL.post.staleTtl, () =>
    callBridge<unknown>('get_discussion', params)
  );
  // Pending-broadcast overlay: merges freshly broadcast votes/posts/edits/
  // deletes that hivemind has not indexed yet. Applied after the cache read
  // and never written back.
  return applyDiscussionOverlays(
    params.author,
    params.permlink,
    unwrap(result) as Record<string, PostLike> | null
  );
}

/**
 * Get account information
 */
export async function getAccount(username: string): Promise<unknown | null> {
  initializeSteemApi();
  const accounts = await api.getAccountsAsync([username]);
  return accounts && accounts.length > 0 ? accounts[0] : null;
}

/**
 * Get accounts information
 */
export async function getAccounts(usernames: string[]): Promise<unknown[]> {
  initializeSteemApi();
  return api.getAccountsAsync(usernames);
}

/**
 * Get the tags assigned to an account by Conveyor
 * (conveyor.get_tags_for_user), signed by the service account
 * (CONVEYOR_USERNAME / CONVEYOR_POSTING_WIF).
 *
 * Conveyor decodes `params` into a struct, so the parameters have to be a
 * named object. The legacy server sent a positional array, which the Go
 * implementation answers with -32602 Invalid params.
 */
export async function getUserTags(account: string): Promise<string[]> {
  const username = process.env.CONVEYOR_USERNAME;
  const wif = process.env.CONVEYOR_POSTING_WIF;
  if (!username || !wif) {
    throw new Error('CONVEYOR_USERNAME / CONVEYOR_POSTING_WIF not configured');
  }

  initializeSteemApi();
  const tags = await api.signedCallAsync(
    'conveyor.get_tags_for_user',
    { uid: account },
    username,
    wif
  );
  if (!Array.isArray(tags)) {
    throw new Error('conveyor.get_tags_for_user returned an unexpected result');
  }
  return tags.filter((tag): tag is string => typeof tag === 'string');
}

/**
 * Get dynamic global properties
 */
export async function getDynamicGlobalProperties(): Promise<unknown> {
  const result = await withCache(
    'steem:dynamic-global-properties',
    CACHE_TTL.dynamicGlobalProperties.ttl,
    CACHE_TTL.dynamicGlobalProperties.staleTtl,
    async () => {
      initializeSteemApi();
      return api.getDynamicGlobalPropertiesAsync();
    }
  );
  return unwrap(result);
}

/**
 * Get following list (legacy getFollowingAsync shape).
 *
 * The page size is fixed at 1000 — legacy loadFollowsLoop's page size and
 * the only value the sole caller (/api/steem/following) ever uses — so it
 * is not a cache-key dimension: an open limit would spray one ~100KB key
 * per variant (audit N-21). The key previously carried a limit suffix;
 * dropping it simply lets old-suffixed keys expire naturally.
 */
const FOLLOWING_PAGE_LIMIT = 1000;

/**
 * Suffix a versioned family's cache key with its invalidation generation
 * (audit CD-03). The follow lists and the communities list key on
 * per-request dimensions (page/limit/cursor/query variants), so a write
 * cannot enumerate the exact keys to delete; the broadcast route bumps the
 * scope's generation counter instead and every key of the previous
 * generation becomes unreachable at once. Old-generation keys expire on
 * their own TTLs. The scope string must match the broadcaster's
 * `{family}:{account}` / family-wide convention exactly.
 */
async function generationSuffix(scope: string): Promise<string> {
  const gen = await getCacheGeneration(scope);
  return `#v${gen}`;
}

export async function getFollowing(account: string, start: string, type: string): Promise<unknown[]> {
  const key = `steem:following:${account}:${type}:${start || '0'}${await generationSuffix(`following:${account}`)}`;
  const limit = FOLLOWING_PAGE_LIMIT;
  const result = await withCache(key, CACHE_TTL.followers.ttl, CACHE_TTL.followers.staleTtl, async () => {
    initializeSteemApi();
    return api.getFollowingAsync(account, start, type, limit);
  });
  return unwrap(result);
}

/**
 * Get account notifications
 */
export async function getAccountNotifications(params: {
  account: string;
  last_id?: number;
  limit?: number;
}): Promise<unknown[]> {
  return callBridge<unknown[]>('account_notifications', params);
}

/**
 * Get user profile from bridge API
 */
export async function getProfile(params: {
  account: string;
  observer?: string;
}): Promise<unknown> {
  // observer personalises the result (e.g. follows-you) — bypass cache when set.
  if (params.observer) {
    return applyProfileOverlay(
      params.account,
      (await callBridge<unknown>('get_profile', params)) as ProfileLike | null
    );
  }

  const key = `steem:profile:${params.account}`;
  const result = await withCache(key, CACHE_TTL.profile.ttl, CACHE_TTL.profile.staleTtl, () =>
    callBridge<unknown>('get_profile', params)
  );
  // The profile overlay merges AFTER the cache layer (like votes/content) so
  // cached entries keep holding pure chain data — covers the hivemind indexing
  // window right after an account_update2 profile save.
  return applyProfileOverlay(params.account, unwrap(result) as ProfileLike | null);
}

/**
 * Get followers list by page
 */
export async function getFollowersByPage(params: {
  account: string;
  page: number;
  limit: number;
  type?: string;
}): Promise<unknown[]> {
  const { account, page, limit, type = 'blog' } = params;
  const key = `steem:followers-page:${account}:${type}:${page}:${limit}${await generationSuffix(`followers-page:${account}`)}`;
  const result = await withCache(key, CACHE_TTL.followers.ttl, CACHE_TTL.followers.staleTtl, () =>
    callBridge<unknown[]>('get_followers_by_page', [account, page, limit, type], 'condenser_api.')
  );
  return unwrap(result);
}

/**
 * Get following list by page
 */
export async function getFollowingByPage(params: {
  account: string;
  page: number;
  limit: number;
  type?: string;
}): Promise<unknown[]> {
  const { account, page, limit, type = 'blog' } = params;
  const key = `steem:following-page:${account}:${type}:${page}:${limit}${await generationSuffix(`following-page:${account}`)}`;
  const result = await withCache(key, CACHE_TTL.followers.ttl, CACHE_TTL.followers.staleTtl, () =>
    callBridge<unknown[]>('get_following_by_page', [account, page, limit, type], 'condenser_api.')
  );
  return unwrap(result);
}

/**
 * Get user subscriptions (communities)
 */
export async function getUserSubscriptions(params: {
  account: string;
}): Promise<unknown[]> {
  return callBridge<unknown[]>('list_all_subscriptions', params);
}

/**
 * List communities
 */
export async function listCommunities(params: {
  observer?: string;
  query?: string;
  sort?: string;
  limit?: number;
}): Promise<unknown[]> {
  // observer personalises the list (e.g. subscribed-to flag) — bypass cache when set.
  if (params.observer) {
    return callBridge<unknown[]>('list_communities', params);
  }

  // Default 20 mirrors the communities route's own fallback (app/api/steem/
  // communities/route.ts), so the key matches what actually reaches the RPC.
  // The route clamps query (64 chars, trimmed), sort (whitelist) and limit
  // ([1, 100]) before calling in, which keeps this key bounded (audit N-21).
  // Family-wide generation scope: a subscribe/unsubscribe shifts subscriber
  // counts in every variant, so the broadcast route bumps one counter for
  // the whole family rather than per community.
  const key = `steem:communities:${params.sort || ''}:${params.query || ''}:${params.limit || 20}${await generationSuffix('communities')}`;
  const result = await withCache(key, CACHE_TTL.communities.ttl, CACHE_TTL.communities.staleTtl, () =>
    callBridge<unknown[]>('list_communities', params)
  );
  return unwrap(result);
}

/**
 * Get community roles
 */
export async function getCommunityRoles(params: {
  community: string;
}): Promise<unknown[]> {
  const key = `steem:community-roles:${params.community}`;
  const result = await withCache(key, CACHE_TTL.communityRoles.ttl, CACHE_TTL.communityRoles.staleTtl, () =>
    callBridge<unknown[]>('list_community_roles', params)
  );
  return unwrap(result);
}

/**
 * Get community subscribers
 */
export async function getCommunitySubscribers(params: {
  community: string;
}): Promise<unknown[]> {
  const key = `steem:community-subscribers:${params.community}`;
  const result = await withCache(key, CACHE_TTL.communityRoles.ttl, CACHE_TTL.communityRoles.staleTtl, () =>
    callBridge<unknown[]>('list_subscribers', params)
  );
  return unwrap(result);
}

/**
 * Get a single community by name (bridge get_community).
 */
export async function getCommunity(params: {
  name: string;
  observer?: string;
}): Promise<unknown> {
  // observer personalises context (role/subscribed) — bypass cache when set.
  if (params.observer) {
    return callBridge<unknown>('get_community', params);
  }
  // Shares the 'communities' family-wide generation scope: a subscribe/
  // unsubscribe shifts this community's subscriber count along with every
  // list variant, so the broadcast route's single counter covers it too.
  const key = `steem:community:${params.name}${await generationSuffix('communities')}`;
  const result = await withCache(key, CACHE_TTL.community.ttl, CACHE_TTL.community.staleTtl, () =>
    callBridge<unknown>('get_community', params)
  );
  return unwrap(result);
}

/**
 * Get a community's moderation log (account_notifications for the community
 * account). Moderation actions are public chain data — this is the data
 * behind legacy's community Activity Log dialog. Non-personalised, so it is
 * cacheable; the route layer restricts it to hive-* names so this cannot be
 * used as a per-account notifications oracle (audit N-14 rationale).
 */
export async function getCommunityNotifications(params: {
  account: string;
  last_id?: number;
  limit?: number;
}): Promise<unknown[]> {
  const key = `steem:community-notifications:${params.account}:${params.last_id || 0}:${params.limit || 100}`;
  const result = await withCache(
    key,
    CACHE_TTL.communityNotifications.ttl,
    CACHE_TTL.communityNotifications.staleTtl,
    () => callBridge<unknown[]>('account_notifications', params)
  );
  return unwrap(result);
}

/**
 * Get unread notifications
 */
export interface UnreadNotificationsResponse {
  error?: {
    message: string;
  };
  [key: string]: unknown;
}

export async function getUnreadNotifications(params: {
  account: string;
}): Promise<UnreadNotificationsResponse> {
  return callBridge('unread_notifications', params);
}

/**
 * Export steem API for direct access if needed
 */
export { steem };

