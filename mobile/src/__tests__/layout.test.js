import { boardColumnWidth, columnsFor, dockSpaceFor, isLandscape, layoutFor, RAIL_BOTTOM_SPACE, RAIL_WIDTH, sceneFrameFor, usesRail } from '../lib/layout/layout';

const notch = { top: 0, right: 59, bottom: 21, left: 59 };

describe('layout', () => {
  it('reads the orientation, and a keyboard-shrunk phone window stays portrait', () => {
    expect(isLandscape(844, 390)).toBe(true);
    expect(isLandscape(390, 844)).toBe(false);
    expect(isLandscape(390, 340)).toBe(false);
  });

  it('only a phone on its side is compact', () => {
    expect(layoutFor({ width: 844, height: 390 })).toMatchObject({ landscape: true, compactHeight: true, twoPane: true });
    expect(layoutFor({ width: 1180, height: 820 })).toMatchObject({ landscape: true, compactHeight: false, twoPane: true });
    expect(layoutFor({ width: 390, height: 844 })).toMatchObject({ landscape: false, compactHeight: false, twoPane: false });
  });

  it('the dock is a rail on landscape phones and a bottom pill elsewhere', () => {
    expect(usesRail(844, 390)).toBe(true);
    expect(usesRail(1180, 820)).toBe(false);
    expect(dockSpaceFor({ width: 844, height: 390, bottomSpace: 98 })).toEqual({ bottom: RAIL_BOTTOM_SPACE, left: RAIL_WIDTH, right: 0 });
    expect(dockSpaceFor({ width: 390, height: 844, bottomSpace: 98 })).toEqual({ bottom: 98, left: 0, right: 0 });
    expect(dockSpaceFor({ width: 844, height: 390, bottomSpace: 98, hidden: true })).toEqual({ bottom: 0, left: 0, right: 0 });
  });

  it('fits columns', () => {
    expect(columnsFor(358, 170, { gap: 12 })).toBe(2);
    expect(columnsFor(780, 170, { gap: 12, max: 4 })).toBe(4);
    expect(columnsFor(90, 170)).toBe(1);
  });
});

describe('board columns', () => {
  it('peeks in portrait and shows three or more in landscape', () => {
    expect(boardColumnWidth(390, false)).toBeCloseTo(304.2);
    expect(Math.floor(780 / (boardColumnWidth(780, true) + 8))).toBe(3);
    expect(Math.floor(662 / (boardColumnWidth(662, true) + 8))).toBeGreaterThanOrEqual(2);
    expect(Math.floor(1180 / (boardColumnWidth(1180, true) + 8))).toBe(4);
  });
});

describe('scene frame', () => {
  const window = { width: 844, height: 390 };

  it('leaves portrait untouched', () => {
    const insets = { top: 47, right: 0, bottom: 34, left: 0 };
    expect(sceneFrameFor({ window: { width: 390, height: 844 }, insets, dock: true }))
      .toEqual({ paddingLeft: 0, paddingRight: 0, insets, width: 390, height: 844 });
  });

  it('clears the notch and the rail for tab screens', () => {
    expect(sceneFrameFor({ window, insets: notch, dock: true })).toEqual({
      paddingLeft: 59 + RAIL_WIDTH, paddingRight: 59,
      insets: { top: 0, right: 0, bottom: 21, left: 0 },
      width: 844 - 118 - RAIL_WIDTH, height: 390,
    });
  });

  it('clears only the notch for screens without the dock', () => {
    expect(sceneFrameFor({ window, insets: notch })).toMatchObject({ paddingLeft: 59, paddingRight: 59, width: 726 });
  });

  it('gives immersive and full-bleed scenes the whole window and the raw insets', () => {
    const full = { paddingLeft: 0, paddingRight: 0, insets: notch, width: 844, height: 390 };
    expect(sceneFrameFor({ window, insets: notch, dock: true, hidden: true })).toEqual(full);
    expect(sceneFrameFor({ window, insets: notch, bleed: true })).toEqual(full);
  });
});
