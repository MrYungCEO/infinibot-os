import { buildTurns } from '../chat/session-sync';
import { sameTurn, stabilizeTurns } from '../chat/turn-identity';

const msgs = [
  { role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 1 },
  { role: 'assistant', content: [{ type: 'text', text: 'hello' }, { type: 'toolCall', id: 't1', name: 'web_search', arguments: { q: 'x' } }], timestamp: 2 },
  { role: 'toolResult', toolCallId: 't1', toolName: 'web_search', content: [{ type: 'text', text: 'res' }], timestamp: 3 },
  { role: 'user', content: [{ type: 'text', text: 'more' }], timestamp: 4 },
];

describe('stabilizeTurns', () => {
  test('a streamed token keeps every finished turn (and only re-creates the live one)', () => {
    const a = stabilizeTurns([], buildTurns(msgs, { runId: 'r1', stream: 'Wor', tools: [] }));
    const b = stabilizeTurns(a, buildTurns(msgs, { runId: 'r1', stream: 'Words', tools: [] }));
    expect(b).not.toBe(a);
    expect(b.length).toBe(a.length);
    for (let i = 0; i < a.length - 1; i += 1) expect(b[i]).toBe(a[i]);
    expect(b.at(-1)).not.toBe(a.at(-1));
    expect(b.at(-1).blocks.at(-1).text).toBe('Words');
  });
  test('nothing changed → the very same array (FlatList data identity)', () => {
    const a = stabilizeTurns([], buildTurns(msgs, null));
    const b = stabilizeTurns(a, buildTurns(msgs, null));
    expect(b).toBe(a);
  });
  test('a changed tool result re-creates that turn', () => {
    const a = stabilizeTurns([], buildTurns(msgs, null));
    const changed = msgs.map((m) => (m.role === 'toolResult' ? { ...m, content: [{ type: 'text', text: 'other' }] } : m));
    const b = stabilizeTurns(a, buildTurns(changed, null));
    expect(b[1]).not.toBe(a[1]);
    expect(b[0]).toBe(a[0]);
  });
  test('sameTurn compares blocks by value', () => {
    expect(sameTurn({ id: 'x', blocks: [{ kind: 'text', text: 'a' }] }, { id: 'x', blocks: [{ kind: 'text', text: 'a' }] })).toBe(true);
    expect(sameTurn({ id: 'x', blocks: [{ kind: 'text', text: 'a' }] }, { id: 'x', blocks: [{ kind: 'text', text: 'b' }] })).toBe(false);
  });
});
