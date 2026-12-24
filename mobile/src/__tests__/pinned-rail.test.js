import { initialsOf, pinnedRailItems, railTapAction } from '../infini/pinned-rail-model';

describe('pinned agent rail (call screen)', () => {
  it('keeps pinned order, dedupes, caps and only trusts http(s) avatars', () => {
    const rows = [
      { agentId: 'cmo', name: 'Chief Marketing Officer', sessionKey: 'agent:cmo:contact', avatarUrl: 'https://x/cmo.png', working: true },
      { agentId: 'cmo', name: 'dup' },
      { agentId: 'main', label: 'Infini', avatarUrl: 'file:///etc/passwd' },
      { agentId: '' },
      ...Array.from({ length: 12 }, (_, i) => ({ agentId: `a${i}` })),
    ];
    const items = pinnedRailItems(rows);
    expect(items).toHaveLength(8);
    expect(items[0]).toMatchObject({ id: 'cmo', initials: 'CM', avatarUrl: 'https://x/cmo.png', working: true, sessionKey: 'agent:cmo:contact' });
    expect(items[1]).toMatchObject({ id: 'main', name: 'Infini', avatarUrl: null });
    expect(pinnedRailItems(undefined)).toEqual([]);
    expect(initialsOf('acme-ceo')).toBe('AC');
  });
  it('tap: talk to the current target, start, or switch a running call', () => {
    expect(railTapAction({ itemId: 'main', targetAgentId: 'main', inCall: false, cliMode: false })).toBe('talk');
    expect(railTapAction({ itemId: 'cmo', targetAgentId: 'main', inCall: false, cliMode: false })).toBe('start');
    expect(railTapAction({ itemId: 'cmo', targetAgentId: 'main', inCall: true, cliMode: false })).toBe('switch');
    expect(railTapAction({ itemId: 'main', targetAgentId: 'main', inCall: true, cliMode: true })).toBe('switch');
  });
});
