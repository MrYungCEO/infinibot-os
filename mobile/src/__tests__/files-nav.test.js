import { SCREEN_ROUTES, flattenScreens } from '../navigation/screen-registry';
import { resolveDeepLink } from '../navigation/deep-links';
import { rootLabels } from '../screens/files/FilesSheets.js';

jest.mock('../screens/files/FilesSheets.js', () => {
  // Only the pure helper is under test; the module's RN components are not rendered.
  const src = require('fs').readFileSync(require('path').join(__dirname, '../screens/files/FilesSheets.js'), 'utf8');
  const body = src.slice(src.indexOf('export function rootLabels'), src.indexOf('// ── Flash'));
  // eslint-disable-next-line no-new-func
  const fn = new Function(`${body.replace('export function', 'function')}; return rootLabels;`)();
  return { rootLabels: fn };
});

describe('Files + Secure Files navigation', () => {
  it('Files is a core page; Secure Files keeps its route', () => {
    const all = flattenScreens();
    const files = all.find((e) => e.key === 'files');
    expect(files).toMatchObject({ screen: 'FilesScreen', section: 'Pages' });
    expect(SCREEN_ROUTES.FilesScreen).toBe('FilesModal');
    expect(SCREEN_ROUTES.SecureFilesScreen).toBe('SecureFilesModal');
    // premium Ionicons, never emoji
    expect(files.icon).toMatch(/^[a-z-]+$/);
  });

  it('deep links open them', () => {
    expect(resolveDeepLink('infinibot://files')?.screen).toBe('FilesScreen');
    expect(resolveDeepLink('infinibot://secure-files')?.screen).toBe('SecureFilesScreen');
  });

  it('disambiguates roots that share a name', () => {
    const base = (p) => p.split('/').pop();
    expect(rootLabels([{ name: 'Website', path: '/a/web/app' }, { name: 'Website', path: '/b/web/site' }, { path: '/x/Docs' }], base))
      .toEqual(['Website · web/app', 'Website · web/site', 'Docs']);
  });
});
