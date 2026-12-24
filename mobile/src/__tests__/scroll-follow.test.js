import {
  AT_BOTTOM_PX, anchoredOffset, initialFollow, isAtBottom, isNearTop, jumpToBottom, onItemsChanged, onScrollMetrics, unreadLabel,
} from '../chat/scroll-follow';

// contentH 2000, viewport 600 → bottom offset = 1400
const m = (y, h = 2000, vh = 600) => ({ contentOffset: { y }, contentSize: { height: h }, layoutMeasurement: { height: vh } });
const ids = (...xs) => xs.map(String);

describe('at-bottom detection', () => {
  test('within threshold of the end is at bottom', () => {
    expect(isAtBottom(m(1400))).toBe(true);
    expect(isAtBottom(m(1400 - AT_BOTTOM_PX))).toBe(true);
    expect(isAtBottom(m(1400 - AT_BOTTOM_PX - 1))).toBe(false);
    expect(isAtBottom(m(0))).toBe(false);
  });
  test('short content (fits the screen) is at bottom', () => {
    expect(isAtBottom(m(0, 300, 600))).toBe(true);
  });
  test('near top', () => {
    expect(isNearTop(m(40))).toBe(true);
    expect(isNearTop(m(900))).toBe(false);
  });
});

describe('opening a session', () => {
  test('first page always scrolls to the latest and is pinned', () => {
    const r = onItemsChanged(initialFollow(), ids(1, 2, 3));
    expect(r.scroll).toBe('end');
    expect(r.state.pinned).toBe(true);
    expect(r.state.unread).toBe(0);
  });
  test('an empty session filling up lands at the latest', () => {
    let s = onItemsChanged(initialFollow(), []).state;
    const r = onItemsChanged(s, ids(1, 2));
    expect(r.scroll).toBe('end');
  });
});

describe('pinned at bottom', () => {
  test('new and streaming messages keep it pinned (scroll to end, no unread)', () => {
    let s = onItemsChanged(initialFollow(), ids(1, 2)).state;
    s = onScrollMetrics(s, m(1400));
    const r = onItemsChanged(s, ids(1, 2, 3));
    expect(r.scroll).toBe('end');
    expect(r.state.unread).toBe(0);
    expect(r.state.pinned).toBe(true);
  });
  test('content growing under a pinned list does not un-pin it', () => {
    let s = onScrollMetrics(initialFollow(), m(1400));
    // a streaming reply grew the content by 500px; offset unchanged
    s = onScrollMetrics(s, m(1400, 2500));
    expect(s.pinned).toBe(true);
  });
});

describe('scrolled up reading', () => {
  const reading = () => {
    let s = onItemsChanged(initialFollow(), ids(1, 2, 3)).state;
    s = onScrollMetrics(s, m(1400));
    return onScrollMetrics(s, m(600)); // user scrolled up
  };
  test('scrolling up un-pins', () => {
    expect(reading().pinned).toBe(false);
  });
  test('new messages do NOT yank (no scroll) and count as unread', () => {
    let r = onItemsChanged(reading(), ids(1, 2, 3, 4));
    expect(r.scroll).toBe(null);
    expect(r.state.unread).toBe(1);
    r = onItemsChanged(r.state, ids(1, 2, 3, 4, 5, 6));
    expect(r.scroll).toBe(null);
    expect(r.state.unread).toBe(3);
    expect(r.state.pinned).toBe(false);
  });
  test('a streaming placeholder replaced by its final message is not counted twice', () => {
    let r = onItemsChanged(reading(), ids(1, 2, 3, 'live-r1'));
    expect(r.state.unread).toBe(1);
    r = onItemsChanged(r.state, ids(1, 2, 3, 'msg-r1'));
    expect(r.state.unread).toBe(1);
  });
  test('the user sending a message always jumps to the latest', () => {
    const r = onItemsChanged(reading(), ids(1, 2, 3, 'u'), (i) => i === 3);
    expect(r.scroll).toBe('end');
    expect(r.state.pinned).toBe(true);
    expect(r.state.unread).toBe(0);
  });
  test('scrolling back to the bottom re-pins and clears the count', () => {
    let s = onItemsChanged(reading(), ids(1, 2, 3, 4)).state;
    s = onScrollMetrics(s, m(1390));
    expect(s.pinned).toBe(true);
    expect(s.unread).toBe(0);
  });
  test('jump to bottom re-pins and clears the count', () => {
    const s = jumpToBottom(onItemsChanged(reading(), ids(1, 2, 3, 4)).state);
    expect(s).toMatchObject({ pinned: true, unread: 0 });
  });
  test('a small nudge up (30 px) while streaming un-pins at once — no 80 px snap-back zone', () => {
    let s = onScrollMetrics(initialFollow(), m(1400));
    s = onScrollMetrics(s, m(1370));
    expect(s.pinned).toBe(false);
    // the next streamed token grows the content; still un-pinned
    s = onScrollMetrics(s, m(1370, 2100));
    expect(s.pinned).toBe(false);
  });
  test('a slow drag (1-2 px per event) is still the reader scrolling up', () => {
    let s = onScrollMetrics(initialFollow(), m(1400));
    s = onScrollMetrics(s, m(1399));
    expect(s.pinned).toBe(false);
  });
  test('content shrinking (stream → shorter final) clamps the offset but keeps it pinned', () => {
    let s = onScrollMetrics(initialFollow(), m(1400));
    s = onScrollMetrics(s, m(1300, 1900));
    expect(s.pinned).toBe(true);
  });
  test('re-pins only near the real end (24 px), not anywhere within 80 px', () => {
    let s = onScrollMetrics(initialFollow(), m(1400));
    s = onScrollMetrics(s, m(900));
    s = onScrollMetrics(s, m(1340));
    expect(s.pinned).toBe(false);
    s = onScrollMetrics(s, m(1390));
    expect(s.pinned).toBe(true);
  });
  test('small downward drifts while reading stay un-pinned', () => {
    const s = onScrollMetrics(reading(), m(700));
    expect(s.pinned).toBe(false);
  });
});

describe('loading older history keeps the position', () => {
  test('a prepend while reading asks to anchor, not to scroll, and is not unread', () => {
    let s = onItemsChanged(initialFollow(), ids(10, 11, 12)).state;
    s = onScrollMetrics(s, m(1400));
    s = onScrollMetrics(s, m(20)); // at the top, reading
    const r = onItemsChanged(s, ids(7, 8, 9, 10, 11, 12));
    expect(r.prepended).toBe(3);
    expect(r.appended).toBe(0);
    expect(r.scroll).toBe('anchor');
    expect(r.state.unread).toBe(0);
    expect(r.state.pinned).toBe(false);
  });
  test('anchored offset shifts by the added height', () => {
    expect(anchoredOffset({ y: 20, h: 2000 }, 3500)).toBe(1520);
    expect(anchoredOffset({ y: 0, h: 2000 }, 1900)).toBe(0);
  });
  test('prepend + new arrival at the same time: anchor and count only the tail', () => {
    let s = onItemsChanged(initialFollow(), ids(10, 11)).state;
    s = onScrollMetrics(onScrollMetrics(s, m(1400)), m(20));
    const r = onItemsChanged(s, ids(8, 9, 10, 11, 12));
    expect(r.scroll).toBe('anchor');
    expect(r.state.unread).toBe(1);
  });
});

test('unread label', () => {
  expect(unreadLabel(0)).toBe('');
  expect(unreadLabel(3)).toBe('3');
  expect(unreadLabel(140)).toBe('99+');
});

describe('local sends (this device) vs other devices', () => {
  test('a send noted for a group key counts as own for a while, then not', () => {
    const { noteLocalSend, sentLocallyWithin } = require('../chat/scroll-follow');
    noteLocalSend('agent:main:groupchat-x', 1000);
    expect(sentLocallyWithin('agent:main:groupchat-x', 20000, 5000)).toBe(true);
    expect(sentLocallyWithin('agent:main:groupchat-x', 20000, 30000)).toBe(false);
    expect(sentLocallyWithin('agent:main:groupchat-other', 20000, 5000)).toBe(false);
  });
  test('a user message from another device does not yank a reader (counts as unread)', () => {
    let s = onItemsChanged(initialFollow(), ids(1, 2, 3)).state;
    s = onScrollMetrics(onScrollMetrics(s, m(1400)), m(500));
    const r = onItemsChanged(s, ids(1, 2, 3, 'remote-user', 'reply'), () => false);
    expect(r.scroll).toBe(null);
    expect(r.state.unread).toBe(2);
  });
});

describe('stable turn keys across history paging', () => {
  const { stableTurnKey } = require('../chat/scroll-follow');
  test('index-based fallback ids become role@timestamp; real ids are kept', () => {
    expect(stableTurnKey({ id: '3-1700000000123', role: 'user', ts: 1700000000123 })).toBe('user@1700000000123');
    expect(stableTurnKey({ id: '0-', role: 'assistant', ts: null })).toBe('0-');
    expect(stableTurnKey({ id: 'local-abc', role: 'user' })).toBe('local-abc');
    expect(stableTurnKey({ id: 'msg_42', role: 'assistant', ts: 5 })).toBe('msg_42');
  });
  test('a prepended page no longer looks like a brand-new transcript', () => {
    const page = (start, n) => Array.from({ length: n }, (_, k) => ({ id: `${k}-${1000 + start + k}`, role: k % 2 ? 'assistant' : 'user', ts: 1000 + start + k }));
    const newest = page(20, 10);
    const withOlder = [...page(10, 10), ...page(20, 10)].map((t, i) => ({ ...t, id: `${i}-${t.ts}` }));
    let s = onItemsChanged(initialFollow(), newest.map(stableTurnKey)).state;
    s = onScrollMetrics(onScrollMetrics(s, m(1400)), m(10));
    const r = onItemsChanged(s, withOlder.map(stableTurnKey));
    expect(r.prepended).toBe(10);
    expect(r.scroll).toBe('anchor');
    expect(r.state.unread).toBe(0);
  });
});

test('the newest-page window dropping old rows at the head does not eat the new-message count', () => {
  let s = onItemsChanged(initialFollow(), ids(1, 2, 3, 4, 5)).state;
  s = onScrollMetrics(onScrollMetrics(s, m(1400)), m(500));
  // 2 new at the tail, the 2 oldest fell out of the 5-row window
  const r = onItemsChanged(s, ids(3, 4, 5, 6, 7));
  expect(r.scroll).toBe(null);
  expect(r.state.unread).toBe(2);
});
