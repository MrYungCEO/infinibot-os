import { nativeEntryForWebPath, openWebPath } from '../navigation/web-link';
import { PLUGINS } from './fixtures-plugins';

const nav = () => {
  const calls = [];
  return { calls, navigate: (...a) => calls.push(a) };
};

describe('web-link: chat links open native screens when one exists', () => {
  test('core pages open natively', () => {
    expect(nativeEntryForWebPath('/workspace', { plugins: PLUGINS })).toMatchObject({ screen: 'WorkspaceScreen' });
    expect(nativeEntryForWebPath('/files', { plugins: PLUGINS })).toMatchObject({ screen: 'FilesScreen' });
    expect(nativeEntryForWebPath('/inbox', { plugins: PLUGINS })).toMatchObject({ screen: 'InboxScreen' });
    expect(nativeEntryForWebPath('/reviews?run=r7', { plugins: PLUGINS })).toMatchObject({ tab: 'Agents', params: { tab: 'reviews', runId: 'r7' } });
  });

  test('every other page opens in the in-app browser, on exactly that address', () => {
    for (const path of ['/grid', '/agency-daily?x=1', '/never-native-xyz']) {
      expect(nativeEntryForWebPath(path, { plugins: PLUGINS })).toBeNull();
      const n = nav();
      expect(openWebPath(n, path, 'X', { plugins: PLUGINS })).toBe(true);
      expect(n.calls[0][0]).toBe('WebSurfaceModal');
      expect(n.calls[0][1]).toMatchObject({ path, title: 'X' });
    }
  });

  test('a core path navigates to its native page, not the browser', () => {
    const n = nav();
    expect(openWebPath(n, '/inbox?view=replies', 'Inbox', { plugins: PLUGINS })).toBe(true);
    expect(n.calls[0][0]).toBe('InboxModal');
    expect(n.calls[0][1]).toMatchObject({ view: 'replies' });
  });

  test('non-paths are ignored', () => {
    expect(nativeEntryForWebPath('https://x.y/z', { plugins: PLUGINS })).toBeNull();
    expect(openWebPath(null, '/reviews')).toBe(false);
  });
});
