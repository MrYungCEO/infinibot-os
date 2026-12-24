/**
 * FloatingDock hides itself when the focused tab's options carry
 * tabBarStyle.display === 'none' (immersive screens, e.g. the Knowledge Graph
 * in landscape). A global default of 'none' in MainTabs' screenOptions would
 * therefore hide the dock on EVERY tab — this locks that out.
 */
const fs = require('fs');
const path = require('path');

test('MainTabs screenOptions do not hide the tab bar globally', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../App.js'), 'utf8');
  const start = src.indexOf('function MainTabs(');
  const block = src.slice(start, src.indexOf('<Tab.Screen', start));
  expect(start).toBeGreaterThan(-1);
  expect(block).toMatch(/screenOptions=\{(\{|\(screen\) => \(\{)/);
  expect(block).not.toMatch(/tabBarStyle\s*:\s*\{\s*display\s*:\s*['"]none['"]/);
});

test('FloatingDock still honours a per-screen immersive tabBarStyle', () => {
  const src = fs.readFileSync(path.join(__dirname, '../components/FloatingDock.js'), 'utf8');
  expect(src).toMatch(/tabBarStyle\?\.display === 'none'\) return null/);
});

test('the tab bar: five core tabs, and More can never be removed', () => {
  const src = fs.readFileSync(path.join(__dirname, '../components/FloatingDock.js'), 'utf8');
  const body = src.slice(src.indexOf('const DOCK_MAX_ITEMS'), src.indexOf('// ─── sizing constants')).replace(/export /g, '');
  // eslint-disable-next-line no-new-func
  const { dockRoutes, DOCK_DEFAULT } = new Function(`${body}; return { dockRoutes, DOCK_DEFAULT };`)();
  const routes = ['Chat', 'Agents', 'VoiceCall', 'Board', 'More', 'Business'].map((name) => ({ name }));
  const names = (sel) => dockRoutes(routes, sel).map((r) => r.name);
  expect(DOCK_DEFAULT).toEqual(['Chat', 'Agents', 'VoiceCall', 'Board', 'More']);
  expect(names(null)).toEqual(DOCK_DEFAULT);
  expect(names(['Business', 'Chat'])).toEqual(['Business', 'Chat', 'More']);
  expect(names(['Chat', 'Agents', 'VoiceCall', 'Board', 'Business'])).toEqual(['Chat', 'Agents', 'VoiceCall', 'Board', 'More']);
  expect(names(['Dashboard', 'Knowledge'])).toEqual(DOCK_DEFAULT); // tabs that no longer exist
});
