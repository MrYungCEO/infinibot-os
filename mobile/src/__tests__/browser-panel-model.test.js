import {
  controlLabel,
  enterView,
  keyEvents,
  leaveView,
  openParams,
  resetViewsForTests,
  scrollEvents,
  tapEvents,
  tapToFrame,
} from '../chat/rich/browser-panel-model';

describe('mobile live browser panel model', () => {
  afterEach(() => resetViewsForTests());

  it('maps a tap to normalized page coordinates (contain letterbox aware)', () => {
    const vp = { width: 1280, height: 800 };
    expect(tapToFrame(160, 100, { width: 320, height: 200 }, vp)).toEqual({ x: 0.5, y: 0.5 });
    // 320×300 box: frame is 320×200, centred → 50 px bars top and bottom.
    expect(tapToFrame(0, 50, { width: 320, height: 300 }, vp)).toEqual({ x: 0, y: 0 });
    expect(tapToFrame(160, 20, { width: 320, height: 300 }, vp)).toBeNull();
    expect(tapToFrame(1, 1, null, vp)).toBeNull();
  });

  it('a tap is move + down + up; keys are down + up; scroll is a wheel', () => {
    expect(tapEvents({ x: 0.2, y: 0.3 }).map((e) => e.type)).toEqual(['move', 'down', 'up']);
    expect(keyEvents('Enter')).toEqual([
      { kind: 'key', type: 'down', key: 'Enter', code: 'Enter', keyCode: 13 },
      { kind: 'key', type: 'up', key: 'Enter', code: 'Enter', keyCode: 13 },
    ]);
    expect(scrollEvents('up')[0]).toMatchObject({ kind: 'wheel', deltaY: -500 });
  });

  it('control strip: Take over while the agent drives, Give back while the user does', () => {
    expect(controlLabel({ by: 'agent' }, true)).toMatchObject({ title: 'Agent is controlling', action: 'take' });
    expect(controlLabel(null, false)).toMatchObject({ action: 'take' });
    expect(controlLabel({ by: 'user' }, true)).toMatchObject({ title: "You're in control", action: 'release' });
  });

  it('open params: only targetId/tabId + profile', () => {
    expect(openParams({ targetId: 'T1', profile: 'chrome', task: 'x' })).toEqual({ targetId: 'T1', profile: 'chrome' });
    expect(openParams({ tabId: 'T2' })).toEqual({ targetId: 'T2' });
    expect(openParams(null)).toEqual({});
  });

  it('the stream closes only when the last visible panel leaves', () => {
    enterView('a');
    enterView('b');
    expect(leaveView('a')).toBe(false);
    expect(leaveView('b')).toBe(true);
    expect(leaveView('b')).toBe(false);
  });
});
