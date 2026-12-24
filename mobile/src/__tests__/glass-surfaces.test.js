/** Shared glass rules: blur budget, theme-following styles, opaque pages, one look everywhere. */
const fs = require('fs');
const path = require('path');
import { blurLimit, freeSlot, slotsUsed, takeSlot } from '../ui-kit/blur-budget';

const SRC = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === '__tests__' ? [] : walk(path.join(d, e.name))) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));

describe('live blur budget', () => {
  test('Android gets few, and none before Android 12', () => {
    expect(blurLimit('android', 30)).toBe(0);
    expect(blurLimit('android', 34)).toBeLessThanOrEqual(6);
    expect(blurLimit('ios', '18')).toBeGreaterThan(blurLimit('android', 34));
  });
  test('slots run out and come back', () => {
    expect([takeSlot(2), takeSlot(2), takeSlot(2)]).toEqual([true, true, false]);
    freeSlot();
    expect(takeSlot(2)).toBe(true);
    freeSlot(); freeSlot(); freeSlot();
    expect(slotsUsed()).toBe(0);
  });
});

test('themed styles follow a theme change', () => {
  jest.isolateModules(() => {
    let v = 0;
    let color = 'gold';
    jest.doMock('react-native', () => ({ StyleSheet: { create: (s) => s }, Platform: { OS: 'ios' } }));
    jest.doMock('../theme/runtime', () => ({ getThemeVersion: () => v }));
    const { themedStyles } = require('../theme/themed-styles');
    const make = jest.fn(() => ({ card: { color } }));
    const s = themedStyles(make);
    expect(make).not.toHaveBeenCalled();
    expect(s.card.color).toBe('gold');
    expect(s.card).toBe(s.card);
    v = 1; color = 'green';
    expect(s.card.color).toBe('green');
    expect(make).toHaveBeenCalledTimes(2);
    expect({ ...s }).toEqual({ card: { color: 'green' } });
  });
});

describe('every screen shows an opaque page', () => {
  const app = fs.readFileSync(path.join(SRC, '../App.js'), 'utf8');
  test('every stack navigator wraps its screens in the shared frame', () => {
    const stacks = app.match(/<(?:Stack|\w*Stack)\.Navigator[^>]*>/g) || app.match(/\.Navigator[^>]*>/g);
    expect(stacks.length).toBeGreaterThan(1);
    stacks.filter((s) => !s.startsWith('<Tab')).forEach((s) => expect(s).toMatch(/screenLayout=\{stackLayout\}/));
    expect(app).toMatch(/<ScreenFrame route=/);
  });
  test('the frame starts with the opaque base colour', () => {
    const b = read('components/ScreenBackdrop.js');
    expect(b).toMatch(/const base = \[styles\.fill, styles\.clip, \{ backgroundColor: colors\.background \}\]/);
  });
});

test('pages take the accent from the theme: no hard-coded gold', () => {
  // Their own art: the 3D mesh and graph, the office, the InfiniBot face and dock mark, terminal colours.
  const art = /\/(kg|mesh|agency-world|infini|assets|whiteboard)\/|generated|AnimatedBackground|NeuralMesh|MeshGamification|FloatingDock|terminal-theme|severity-tokens|palettes|kg-model|web-base|workspace-templates|comms-model|backend-brand|WorldTerminalPanel/;
  const bad = walk(SRC).filter((f) => !art.test(f) && /#D4AF37|212, ?175, ?55/i.test(fs.readFileSync(f, 'utf8')));
  expect(bad.map((f) => path.relative(SRC, f))).toEqual([]);
});
