import {
  resolveStorePolicy, isPurchaseUrl, blockedByStorePolicy, isFinancePlugin,
  filterPluginListForStore, buildPurchaseHideJS, MANAGE_PLAN_TEXT,
} from '../lib/store-policy';

const ios = resolveStorePolicy({ os: 'ios', extra: {} });
const android = resolveStorePolicy({ os: 'android', extra: {} });
const web = resolveStorePolicy({ os: 'web', extra: {} });

describe('resolveStorePolicy', () => {
  test('iOS defaults: no digital purchases, trading hidden', () => {
    expect(ios).toMatchObject({ ios: true, noDigitalPurchases: true, externalPurchaseLink: false, hideTrading: true });
  });
  test('web and Android are unaffected', () => {
    for (const p of [android, web]) expect(p).toMatchObject({ ios: false, noDigitalPurchases: false, hideTrading: false });
  });
  test('build switches', () => {
    const p = resolveStorePolicy({ os: 'ios', extra: { storePolicy: { iosPurchases: 'external-link', iosShowTrading: true } } });
    expect(p).toMatchObject({ noDigitalPurchases: false, externalPurchaseLink: true, hideTrading: false });
  });
  test('manage-plan copy has no URL scheme', () => {
    expect(MANAGE_PLAN_TEXT).toBe('Manage your plan at infinibotos.com');
    expect(MANAGE_PLAN_TEXT).not.toMatch(/https?:/);
  });
});

describe('isPurchaseUrl', () => {
  test.each([
    'https://whop.com/checkout/plan_123',
    'https://whop.com/infinibot/',
    'https://buy.stripe.com/abc',
    'https://checkout.stripe.com/c/pay/x',
    'https://cloud.infinibotos.com/pricing',
    'https://infinibotos.com/licenses/tiers',
    'https://cloud.infinibotos.com/app/usage?plans=1',
    'http://100.64.1.2:18789/plugins?upgrade=1',
    'https://kinglyvault.com/pricing',
  ])('%s is a purchase page', (u) => expect(isPurchaseUrl(u)).toBe(true));

  test.each([
    'https://cloud.infinibotos.com/privacy',
    'https://cloud.infinibotos.com/support',
    'https://github.com/whop/whatever',
    'https://example.com/pricing',
    'http://192.168.1.5:18789/chat',
    'mailto:support@example.com',
    'not a url',
    '',
    null,
  ])('%s is not', (u) => expect(isPurchaseUrl(u)).toBe(false));
});

test('blockedByStorePolicy only blocks on iOS', () => {
  const u = 'https://whop.com/checkout/x';
  expect(blockedByStorePolicy(u, ios)).toBe(true);
  expect(blockedByStorePolicy(u, android)).toBe(false);
  expect(blockedByStorePolicy(u, web)).toBe(false);
  expect(blockedByStorePolicy('https://cloud.infinibotos.com/privacy', ios)).toBe(false);
});

describe('finance plugins', () => {
  const list = { plugins: [
    { id: 'infinitrade' }, { id: 'solatrix' }, { id: 'crypto-wallet' }, { id: 'signal' },
    { id: 'notion' }, { id: 'robovoice' }, { id: 'trade-copier' },
  ], pluginApiVersion: 2 };
  test('classifier', () => {
    expect(isFinancePlugin({ id: 'infinitrade' })).toBe(true);
    expect(isFinancePlugin({ id: 'signal' })).toBe(false); // the messaging app
    expect(isFinancePlugin({ id: 'notion' })).toBe(false);
    expect(isFinancePlugin(null)).toBe(false);
  });
  test('iOS hides them, others keep the list untouched', () => {
    expect(filterPluginListForStore(list, ios).plugins.map((p) => p.id)).toEqual(['signal', 'notion', 'robovoice']);
    expect(filterPluginListForStore(list, ios).pluginApiVersion).toBe(2);
    expect(filterPluginListForStore(list, android)).toBe(list);
    expect(filterPluginListForStore(null, ios)).toBe(null);
  });
});

test('purchase-hide script only on iOS and parses', () => {
  expect(buildPurchaseHideJS(android)).toBe('');
  const js = buildPurchaseHideJS(ios);
  expect(js).toContain("data-ios-app");
  // eslint-disable-next-line no-new-func
  expect(() => new Function(js)).not.toThrow();
});
