import { activeOptions } from '../screens/tasks/TaskControls';
import { tasksOfProject } from '../hooks/useKanban';
import { needsDevServer, nextDevice, previewTarget, previewWidth } from '../screens/workspace/workspace-model';

jest.mock('../ui-kit', () => ({ HIT: { min: 44 }, RADIUS: {}, SPACE: {} }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native', () => ({ StyleSheet: { create: (x) => x, hairlineWidth: 1 } }));
jest.mock('../utils/haptics', () => ({ tap: () => {} }));

test('every filter that narrows the list shows as a removable chip; sorting does not', () => {
  const set = jest.fn(); const sub = jest.fn();
  const out = activeOptions(
    [
      { key: 'p', value: 'High', defaultValue: 'All', onChange: set, options: [{ key: 'High', label: 'High' }] },
      { key: 's', value: 'Name', defaultValue: 'Priority', counts: false, onChange: set, options: [] },
    ],
    [{ key: 'sub', label: 'Hide sub-projects', value: true, onChange: sub }],
  );
  expect(out.map((o) => o.label)).toEqual(['High', 'Hide sub-projects']);
  out.forEach((o) => o.clear());
  expect(set).toHaveBeenCalledWith('All');
  expect(sub).toHaveBeenCalledWith(false);
});

test('preview: phone width is 1:1 on a phone, other sizes keep their own', () => {
  expect(previewWidth('mobile', 412)).toBe(412);
  expect(previewWidth('desktop', 412)).toBe(1280);
  expect(previewWidth('mobile', 900)).toBe(390);
  expect(['mobile', 'tablet', 'desktop'].map(nextDevice)).toEqual(['tablet', 'desktop', 'mobile']);
});

test('preview: an app with a dev server never falls back to its blank index.html', () => {
  const base = { workspace: { id: 'w', path: '/a' }, tree: [{ name: 'index.html', path: '/a/index.html', type: 'file', kind: 'file' }], nonce: 0 };
  expect(previewTarget({ ...base, hasDevServer: true })).toBeNull();
  expect(needsDevServer({ devCmd: 'dev' }, false)).toBe(true);
  expect(needsDevServer({ devCmd: null }, false)).toBe(false);
  expect(needsDevServer(null, true)).toBe(true);
});

test('when Notion is down, a project board still shows only its own tasks', () => {
  const all = [{ id: 1, projectId: 'a' }, { id: 2, projectIds: ['b', 'a'] }, { id: 3, projectId: 'b' }, { id: 4 }];
  expect(tasksOfProject(all, 'a').map((t) => t.id)).toEqual([1, 2]);
  expect(tasksOfProject(all, null)).toHaveLength(4);
  expect(tasksOfProject(null, 'a')).toEqual([]);
});
