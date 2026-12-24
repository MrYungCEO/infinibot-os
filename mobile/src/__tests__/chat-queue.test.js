import { isStopWord, mergeQueueItems, parseQueueSnapshot } from '../chat/chat-queue';

describe('chat-queue helpers', () => {
  it('matches the gateway stop words', () => {
    for (const w of ['/stop', 'stop', 'STOP', ' esc ', 'abort', 'wait', 'exit', 'interrupt']) expect(isStopWord(w)).toBe(true);
    expect(isStopWord('stop the build')).toBe(false);
    expect(isStopWord('')).toBe(false);
  });

  it('parses a chat.queue snapshot', () => {
    const snap = parseQueueSnapshot({ sessionKey: 'k', items: [{ id: 'a', message: 'hi', mode: 'queue', attachmentCount: 2 }, null, { nope: 1 }], paused: true, busy: true });
    expect(snap.items).toHaveLength(1);
    expect(snap.items[0]).toMatchObject({ id: 'a', message: 'hi', attachmentCount: 2 });
    expect(snap.paused).toBe(true);
    expect(parseQueueSnapshot(null)).toEqual({ items: [], paused: false, busy: false });
  });

  it('server rows replace optimistic ones; settled ids never reappear', () => {
    const merged = mergeQueueItems([{ id: 'a', message: 'srv' }], [{ id: 'a', message: 'local', pending: true }, { id: 'b', pending: true }, { id: 'c', pending: true }], new Set(['c']));
    expect(merged.map((i) => i.id)).toEqual(['a', 'b']);
    expect(merged[0].message).toBe('srv');
  });
});
