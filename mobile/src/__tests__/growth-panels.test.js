import { actionMethodAllowed, isPluginKind, safeHref } from '../chat/rich/plugin-panel-model';

describe('plugin panel body helpers', () => {
  it('recognises plugin kinds', () => {
    expect(isPluginKind('content-studio.research')).toBe(true);
    expect(isPluginKind('kanban')).toBe(false);
  });
  it('only lets a card call its own plugin RPCs', () => {
    expect(actionMethodAllowed('content-studio.hooks', 'content-studio.growth.hooks.pick')).toBe(true);
    expect(actionMethodAllowed('content-studio.hooks', 'flypic.generate.start')).toBe(false);
    expect(actionMethodAllowed('content-studio.hooks', 'chat.panel.refresh')).toBe(false);
  });
  it('allows https and in-app links only', () => {
    expect(safeHref('https://www.youtube.com/shorts/x')).toBe('https://www.youtube.com/shorts/x');
    expect(safeHref('/content-pages?mode=growth')).toBe('/content-pages?mode=growth');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('//evil.com')).toBeNull();
  });
});

import { buildTurns } from '../chat/session-sync';
import { mergeLedgerPanels, withLedgerPanels } from '../chat/panel-ledger';

describe('panel ledger merge (CLI-brain cards)', () => {
  const ref = { v: 1, panelId: 'p1', kind: 'content-studio.hooks', query: { setId: 'h' }, title: 'Hooks', display: 'inline', summary: '10 hooks', count: 10, empty: false, error: null, link: { tab: 'content-pages', label: 'Open' }, refreshMs: 0, ts: 1 };
  it('splices ledger cards between user and reply by time and renders a panel block', () => {
    const msgs = [
      { role: 'user', content: 'hooks please', timestamp: 1794715000000 },
      { role: 'assistant', content: [{ type: 'text', text: 'Here you go' }], timestamp: 1794715030000 },
    ];
    const merged = mergeLedgerPanels(msgs, [{ ts: 1794715010000, tool: 'content_growth', ref }]);
    expect(merged.map((m) => m.role)).toEqual(['user', 'toolResult', 'assistant']);
    const turns = buildTurns(merged);
    const blocks = turns.flatMap((t) => t.blocks || []);
    expect(blocks.some((b) => b.kind === 'panel' && b.panel.kind === 'content-studio.hooks')).toBe(true);
  });
  it('is a no-op without panels', () => {
    const msgs = [{ role: 'user', content: 'x', timestamp: 1 }];
    expect(mergeLedgerPanels(msgs, undefined)).toBe(msgs);
  });
});

describe('withLedgerPanels', () => {
  it('merges panels into chat.history responses only', async () => {
    const ref = { v: 1, panelId: 'p2', kind: 'content-studio.research', query: {}, title: 'R', display: 'inline', summary: '', count: 0, empty: false, error: null, link: { tab: 'x', label: 'y' }, refreshMs: 0, ts: 1 };
    const raw = async (m) => (m === 'chat.history' ? { messages: [{ role: 'user', content: 'q', timestamp: 1794715000000 }], panels: [{ ts: 1794715001000, tool: 'content_growth', ref }] } : { ok: 1 });
    const wrapped = withLedgerPanels(raw);
    expect((await wrapped('chat.history', {})).messages).toHaveLength(2);
    expect(await wrapped('other', {})).toEqual({ ok: 1 });
  });
});
