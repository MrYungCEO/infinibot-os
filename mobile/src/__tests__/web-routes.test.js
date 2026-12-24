/** Non-core pages go to the in-app browser; its page picker and address bar. */
import { resolveDestination } from '../navigation/deep-links';
import { BROWSER_SECTIONS, browserSections, coreOrWeb, isCoreEntry, resolveAddressInput, titleForWebPath } from '../navigation/web-routes';
import { SCREEN_ROUTES, BUSINESS_STACK_SCREENS } from '../navigation/screen-registry';
import { derivePluginSections } from '../plugins/plugin-nav';
import { PLUGINS } from './fixtures-plugins';

const go = (u) => resolveDestination(u, { plugins: PLUGINS });

describe('deep links', () => {
  test.each([
    ['infinibot://', '/dashboard'],
    ['infinibot://documents/doc-42', '/notes/doc-42'],
    ['infinibot://learn/infinitrade', '/learn/infinitrade'],
    ['infinibot://settings', '/settings'],
    ['infinibot://vault', '/vault'],
    ['infinibot://ideas', '/notes?view=ideas'],
    ['infinibot://reports/rpt_1', '/reports?report=rpt_1'],
    ['infinibot://plugin/infinitrade/signals?signal=s1', '/infinitrade/signals?signal=s1'],
    ['/grid', '/grid'],
    ['/channels/telegram', '/channels/telegram'],
    ['/autonomy?view=goals', '/autonomy?view=goals'],
  ])('%s opens the browser at %s', (link, path) => {
    expect(go(link).webPath).toBe(path);
  });

  test.each([
    ['infinibot://board/task/t9', { tab: 'Board', params: { taskId: 't9' } }],
    ['infinibot://chat/agent%3Amain', { tab: 'Chat', sessionKey: 'agent:main' }],
    ['infinibot://approvals/ap-1', { screen: 'ApprovalsScreen', params: { approvalId: 'ap-1' } }],
    ['infinibot://inbox', { screen: 'InboxScreen' }],
    ['infinibot://files', { screen: 'FilesScreen' }],
    ['infinibot://terminals', { screen: 'TerminalsScreen' }],
    ['infinibot://schedule', { screen: 'ScheduleScreen' }],
    ['infinibot://content', { screen: 'ContentPagesScreen' }],
    ['infinibot://memory', { screen: 'MemoryScreen' }],
    ['infinibot://voice', { screen: 'InfiniCallScreen' }],
    ['/workspace', { screen: 'WorkspaceScreen' }],
    ['infinibot://runs/run-7', { tab: 'Agents', params: { tab: 'reviews', runId: 'run-7' } }],
    ['/workflows', { tab: 'Agents', params: { tab: 'workflows' } }],
    ['/mesh', { tab: 'Agents', params: { tab: 'mesh' } }],
    ['/issues', { tab: 'Agents', params: { tab: 'issues' } }],
  ])('%s stays native', (link, want) => {
    const e = go(link);
    expect(e).toMatchObject(want);
    expect(e.webPath).toBeUndefined();
    expect(e).not.toHaveProperty('originPath');
  });

  test('the connect link is never turned into a web page', () => {
    expect(go('infinibot://connect?url=ws%3A%2F%2Fh%3A18789&token=t')).toMatchObject({ connect: { token: 't' } });
  });
});

test('no registered native screen is a dead end: core, or it has a web page', () => {
  const app = new Set(['SettingsScreen']); // native through APP_UTILITIES, /settings from a link
  for (const screen of [...Object.keys(SCREEN_ROUTES), ...Object.keys(BUSINESS_STACK_SCREENS)]) {
    const out = coreOrWeb({ screen });
    expect({ screen, ok: isCoreEntry(out) || Boolean(out.webPath) || app.has(screen) }).toEqual({ screen, ok: true });
  }
});

describe('page picker', () => {
  const paths = (s) => s.flatMap((x) => x.items.map((i) => i.webPath));

  test('lists the non-core pages once each', () => {
    const all = paths(browserSections(null));
    expect(new Set(all).size).toBe(all.length);
    for (const p of ['/dashboard', '/mesh', '/workflows', '/notes?view=ideas', '/research', '/people', '/leads', '/vault', '/settings', '/plugins']) expect(all).toContain(p);
    for (const p of all) expect(p).toMatch(/^\/[a-z]/);
  });

  test("a loaded plugin's own pages replace the static ones", () => {
    const sections = browserSections(derivePluginSections(PLUGINS));
    expect(sections.some((s) => s.items.some((i) => i.webPath === '/infinitrade/signals'))).toBe(true);
    expect(BROWSER_SECTIONS.find((s) => s.title === 'Business').items.every((i) => i.plugin)).toBe(true);
    expect(sections.some((s) => s.title === 'Business')).toBe(false);
  });

  test('names the page that is open', () => {
    const s = browserSections(null);
    expect(titleForWebPath('/mesh?x=1', s)).toBe('Agent Mesh');
    expect(titleForWebPath('/notes?view=ideas', s)).toBe('Ideas');
    expect(titleForWebPath('/notes/abc', s)).toBe('Documents');
    expect(titleForWebPath('/nothing-here', s)).toBeNull();
  });

  test('address bar: our pages stay, other sites go outside, scripts are refused', () => {
    const o = 'https://box.tail1.ts.net';
    expect(resolveAddressInput('mesh', o)).toEqual({ path: '/mesh' });
    expect(resolveAddressInput('/notes?view=ideas', o)).toEqual({ path: '/notes?view=ideas' });
    expect(resolveAddressInput(`${o}/learn?x=1`, o)).toEqual({ path: '/learn?x=1' });
    expect(resolveAddressInput('https://example.com/a', o)).toEqual({ external: 'https://example.com/a' });
    expect(resolveAddressInput('javascript:alert(1)', o)).toBeNull();
    expect(resolveAddressInput('//evil.example', o)).toBeNull();
    expect(resolveAddressInput('', o)).toBeNull();
  });
});
