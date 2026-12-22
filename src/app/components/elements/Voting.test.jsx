import React from 'react';
import { IntlProvider } from 'react-intl';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { configure, mount, shallow } from 'enzyme';
import Adapter from 'enzyme-adapter-react-15';
import { fromJS, Map } from 'immutable';
import renderer from 'react-test-renderer';
import rootReducer from 'app/redux/RootReducer';
import Dropdown from 'app/components/elements/Dropdown';
import Slider from 'react-rangeslider';
import Voting from './Voting';
import configureMockStore from 'redux-mock-store';

global.window = {};
import localStorage from 'mock-local-storage';
window.localStorage = global.localStorage;

configure({ adapter: new Adapter() });

const mockGlobal = Map({
    props: Map({ sbd_print_rate: 99 }),
    feed_price: Map({
        base: '5 SBD',
        quote: '10 STEEM',
    }),
    content: Map({
        test: Map({
            author: 'Jane Doe',
            permlink: 'zip',
            active_votes: Map({}),
            stats: {
                total_votes: 1,
            },
            max_accepted_payout: '999999 SBD',
            percent_steem_dollars: 0,
            pending_payout_value: '10 SBD',
            payout_at: '2018-03-30T10:00:00Z',
            pending_payout_sbd: 99,
        }),
    }),
});

const mockUser = Map({ current: Map({ username: 'Janice' }) });

// effective_vests above VOTE_WEIGHT_DROPDOWN_THRESHOLD: the upvote chevron
// opens the weight slider instead of voting immediately
const sliderUser = Map({
    current: Map({ username: 'Janice', effective_vests: 50 * 1e6 }),
});

const voteTestObj = fromJS({
    stats: {
        total_votes: 1,
    },
    max_accepted_payout: '999999 SBD',
    percent_steem_dollars: 0,
    pending_payout_value: '10 SBD',
    payout_at: '2018-03-30T10:00:00Z',
});

const marketPrice = fromJS([
    {
        timepoint: '2020-09-25T10:00:00Z',
        price_usd: '0.01',
    },
]);

const vests_per_steem = 2000;

describe('Voting', () => {
    it('should render flag if user is logged in and flag prop is true.', () => {
        const mockStore = configureMockStore()({
            global: mockGlobal,
            offchain: {},
            user: mockUser,
            transaction: {},
            discussion: {},
            routing: {},
            app: {},
        });
        let wrapped = shallow(
            <Voting
                flag={true}
                vote={(w, p) => {}}
                post={voteTestObj}
                price_per_steem={1}
                sbd_print_rate={10000}
                vests_per_steem={vests_per_steem}
                store={mockStore}
            />
        ).dive();
        const downvoteLink = wrapped.find(
            '.Voting__button-down a#downvote_button'
        );

        expect(wrapped.find('.Voting').length).toEqual(1);
        expect(downvoteLink.exists()).toBe(true);
        expect(downvoteLink.prop('href')).toBe('#');
        expect(downvoteLink.hasClass('flag')).toBe(true);
        expect(downvoteLink.prop('title')).toBeTruthy();
    });

    it('should dispatch an action when flag is clicked and myVote is negative', () => {
        const mockStore = configureMockStore()({
            global: mockGlobal,
            offchain: {},
            user: mockUser,
            transaction: {},
            discussion: {},
            routing: {},
            app: {},
        });
        let wrapped = shallow(
            <Voting
                flag={true}
                myVote={-666}
                vote={(w, p) => {}}
                post={voteTestObj}
                price_per_steem={1}
                sbd_print_rate={10000}
                vests_per_steem={vests_per_steem}
                store={mockStore}
            />
        ).dive();
        wrapped.find('#revoke_downvote_button').simulate('click');
        expect(mockStore.getActions()[0].type).toEqual(
            'transaction/BROADCAST_OPERATION'
        );
        expect(mockStore.getActions()[0].payload.operation.weight).toEqual(0);
        expect(mockStore.getActions()[0].payload.operation.voter).toEqual(
            'Janice'
        );
    });

    it('should render upvote and should not render flag if user is logged in and flag prop is false.', () => {
        const mockStore = configureMockStore()({
            global: mockGlobal,
            offchain: {},
            user: mockUser,
            transaction: {},
            discussion: {},
            routing: {},
            app: {},
        });
        let wrapped = shallow(
            <Voting
                flag={false}
                vote={(w, p) => {}}
                post={voteTestObj}
                price_per_steem={1}
                sbd_print_rate={10000}
                vests_per_steem={vests_per_steem}
                store={mockStore}
            />
        ).dive();
        expect(wrapped.find('#downvote_button').length).toEqual(1);
        expect(wrapped.find('.upvote').length).toEqual(1);
    });

    it('should dispatch an action with payload when upvote button is clicked.', () => {
        const mockStore = configureMockStore()({
            global: mockGlobal,
            offchain: {},
            user: mockUser,
            transaction: {},
            discussion: {},
            routing: {},
            app: {},
        });
        let wrapped = shallow(
            <Voting
                flag={false}
                vote={(w, p) => {}}
                post={voteTestObj}
                price_per_steem={1}
                sbd_print_rate={10000}
                vests_per_steem={vests_per_steem}
                store={mockStore}
            />
        ).dive();
        wrapped.find('#upvote_button').simulate('click');
        expect(mockStore.getActions()[0].type).toEqual(
            'transaction/BROADCAST_OPERATION'
        );
        expect(mockStore.getActions()[0].payload.operation.weight).toEqual(
            10000
        );
        expect(mockStore.getActions()[0].payload.operation.voter).toEqual(
            'Janice'
        );
    });

    it('should show all SP if percent_steem_dollars is 0', () => {
        const post_obj = fromJS({
            stats: {
                total_votes: 1,
            },
            max_accepted_payout: '999999 SBD',
            percent_steem_dollars: 0,
            pending_payout_value: '10 SBD',
            payout_at: '2018-03-30T10:00:00Z',
        });
        const store = createStore(rootReducer);
        const component = renderer.create(
            <Provider store={store}>
                <IntlProvider locale="en">
                    <Voting
                        vote={(w, p) => {}}
                        post={post_obj}
                        price_per_steem={1}
                        vests_per_steem={vests_per_steem}
                        sbd_print_rate={10000}
                    />
                </IntlProvider>
            </Provider>
        );
        expect(JSON.stringify(component.toJSON())).toContain(
            '0.00 SBD, <br>&nbsp;&nbsp;&nbsp;&nbsp;10.00 SP'
        );
    });

    it('should omit liquid steem if print rate is 10000', () => {
        const store = createStore(rootReducer);
        const post_obj = fromJS({
            stats: {
                total_votes: 1,
            },
            max_accepted_payout: '999999 SBD',
            percent_steem_dollars: 10000,
            pending_payout_value: '10 SBD',
            payout_at: '2018-03-30T10:00:00Z',
        });
        const component = renderer.create(
            <Provider store={store}>
                <IntlProvider locale="en">
                    <Voting
                        vote={(w, p) => {}}
                        post={post_obj}
                        price_per_steem={1}
                        vests_per_steem={vests_per_steem}
                        sbd_print_rate={10000}
                    />
                </IntlProvider>
            </Provider>
        );
        expect(JSON.stringify(component.toJSON())).toContain(
            '5.00 SBD, <br>&nbsp;&nbsp;&nbsp;&nbsp;5.00 SP'
        );
    });

    it('should show liquid steem if print rate is < 10000', () => {
        const post_obj = fromJS({
            stats: {
                total_votes: 1,
            },
            max_accepted_payout: '999999 SBD',
            percent_steem_dollars: 10000,
            pending_payout_value: '10 SBD',
            payout_at: '2018-03-30T10:00:00Z',
        });
        const store = createStore(rootReducer);
        const component = renderer.create(
            <Provider store={store}>
                <IntlProvider locale="en">
                    <Voting
                        vote={(w, p) => {}}
                        post={post_obj}
                        price_per_steem={1}
                        sbd_print_rate={5000}
                        vests_per_steem={vests_per_steem}
                    />
                </IntlProvider>
            </Provider>
        );
        expect(JSON.stringify(component.toJSON())).toContain(
            '2.50 SBD, <br>&nbsp;&nbsp;&nbsp;&nbsp;2.50 STEEM, <br>&nbsp;&nbsp;&nbsp;&nbsp;5.00 SP'
        );
    });

    describe('weight slider', () => {
        let nowSpy;

        afterEach(() => {
            if (nowSpy) {
                nowSpy.mockRestore();
                nowSpy = null;
            }
        });

        const mockNow = value => {
            nowSpy = jest.spyOn(Date, 'now').mockReturnValue(value);
            return nowSpy;
        };

        const renderVoting = user => {
            const mockStore = configureMockStore()({
                global: mockGlobal,
                offchain: {},
                user,
                transaction: {},
                discussion: {},
                routing: {},
                app: {},
            });
            const wrapped = shallow(
                <Voting
                    vote={(w, p) => {}}
                    post={voteTestObj}
                    price_per_steem={1}
                    sbd_print_rate={10000}
                    vests_per_steem={vests_per_steem}
                    store={mockStore}
                />
            ).dive();
            return { mockStore, wrapped };
        };

        const renderSlider = () => {
            const { mockStore, wrapped } = renderVoting(sliderUser);
            // With enough vesting shares the chevron is a Dropdown entry, not
            // a direct vote link.
            expect(wrapped.find('#upvote_button').length).toEqual(0);
            const dropdown = wrapped
                .find('.Voting__button-up')
                .find(Dropdown)
                .dive();
            return { mockStore, wrapped, dropdown };
        };
        const fakeEvent = { preventDefault: () => {} };
        const clickChevron = dropdown =>
            dropdown
                .find('a')
                .at(0)
                .simulate('click', fakeEvent);
        const clickConfirm = dropdown =>
            dropdown.find('a.confirm_weight').simulate('click', fakeEvent);
        const broadcastWeights = mockStore =>
            mockStore
                .getActions()
                .filter(a => a.type === 'transaction/BROADCAST_OPERATION')
                .map(a => a.payload.operation.weight);

        it('opens the slider without voting', () => {
            const { mockStore, dropdown } = renderSlider();
            clickChevron(dropdown);
            expect(dropdown.find('a.confirm_weight').length).toEqual(1);
            expect(broadcastWeights(mockStore)).toEqual([]);
        });

        it('ignores a confirm click that lands right after opening and keeps the popup open', () => {
            const now = mockNow(1700000000000);
            const { mockStore, wrapped, dropdown } = renderSlider();
            clickChevron(dropdown);
            // The popup's confirm button sits exactly on top of the chevron,
            // so the second click of a double click hits it while the popup
            // is still invisible.
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([]);
            expect(wrapped.state('showWeight')).toBe(true);
            now.mockReturnValue(1700000000500);
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([10000]);
        });

        it('respects the 500ms confirm delay boundary', () => {
            const now = mockNow(1700000000000);
            const { mockStore, wrapped, dropdown } = renderSlider();
            clickChevron(dropdown);
            now.mockReturnValue(1700000000499);
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([]);
            expect(wrapped.state('showWeight')).toBe(true);
            now.mockReturnValue(1700000000500);
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([10000]);
        });

        it('allows confirm immediately after the user adjusts the slider', () => {
            const now = mockNow(1700000000000);
            const { mockStore, dropdown } = renderSlider();
            clickChevron(dropdown);
            now.mockReturnValue(1700000000200);
            dropdown
                .find(Slider)
                .props()
                .onChange(6000);
            now.mockReturnValue(1700000000400);
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([6000]);
        });

        it('does not get stuck if the system clock moves backwards', () => {
            const now = mockNow(1700000001000);
            const { mockStore, dropdown } = renderSlider();
            clickChevron(dropdown);
            now.mockReturnValue(1700000000500);
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([10000]);
        });

        it('votes with the slider weight once the popup had time to show', () => {
            const now = mockNow(1700000000000);
            const { mockStore, dropdown } = renderSlider();
            clickChevron(dropdown);
            dropdown
                .find(Slider)
                .props()
                .onChange(6000);
            now.mockReturnValue(1700000001000);
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([6000]);
        });

        it('ignores confirm clicks after the popup was closed via CloseButton', () => {
            const now = mockNow(1700000000000);
            const { mockStore, dropdown } = renderSlider();
            clickChevron(dropdown);
            now.mockReturnValue(1700000001000);
            dropdown
                .find('CloseButton')
                .props()
                .onClick();
            // The popup keeps fading out for a moment and its confirm button
            // is still under the cursor; a re-click must not vote.
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([]);
        });

        it('ignores confirm clicks after the popup was closed via Dropdown onHide', () => {
            const now = mockNow(1700000000000);
            const { mockStore, wrapped, dropdown } = renderSlider();
            clickChevron(dropdown);
            now.mockReturnValue(1700000001000);
            wrapped
                .find('.Voting__button-up')
                .find(Dropdown)
                .props()
                .onHide();
            clickConfirm(dropdown);
            expect(broadcastWeights(mockStore)).toEqual([]);
        });

        it('does not broadcast direct 100% votes while auto-login is still loading effective_vests', () => {
            const loadingUser = Map({
                maybeLoggedIn: true,
                current: Map({ username: 'Janice' }),
            });
            const { mockStore, wrapped } = renderVoting(loadingUser);
            wrapped.find('#upvote_button').simulate('click', fakeEvent);
            wrapped.find('#downvote_button').simulate('click', fakeEvent);
            expect(broadcastWeights(mockStore)).toEqual([]);

            // Once effective_vests arrives above the threshold, the slider is enabled.
            const loaded = renderSlider();
            expect(loaded.wrapped.find('#upvote_button').length).toEqual(0);
            expect(
                loaded.wrapped.find('.Voting__button-up').find(Dropdown).length
            ).toEqual(1);
        });
    });
});
