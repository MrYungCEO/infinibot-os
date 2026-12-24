// store-policy.js — App Store rules that apply only to the iOS app.
//
// The iOS app is a "reader"-style client for an InfiniBot gateway or
// InfiniBot Cloud: it sells no digital goods (App Review Guideline 3.1.1).
// On iOS we therefore hide buy / upgrade / checkout buttons, block navigation
// to external purchase pages (in the embedded control UI and in chat links),
// and show "Manage your plan at infinibotos.com" with no link.
//
// Regulated finance features (trading, crypto wallets, signal copiers) are
// also hidden on iOS by default (Guidelines 3.1.5 / 5.x need an Organization
// developer account and the right licences).
//
// Web and Android are unaffected. Build-time switches (app.config.js →
// extra.storePolicy, from env):
//   INFINIBOT_IOS_PURCHASES = 'none' (default) | 'external-link'
//     'external-link' = the US-storefront External Purchase Link entitlement
//     (StoreKit External Purchase Link Entitlement, US only). Not enabled: the
//     owner must request the entitlement from Apple first.
//   INFINIBOT_IOS_SHOW_TRADING = '1' to show the finance plugins on iOS.
//
// Everything below the React Native import is pure and unit-tested
// (src/__tests__/store-policy.test.js).

import { Platform } from 'react-native';

export const MANAGE_PLAN_TEXT = 'Manage your plan at infinibotos.com';

/** Pure: resolve the policy for a platform + the build's extra.storePolicy. */
export function resolveStorePolicy({ os, extra } = {}) {
  const sp = (extra && extra.storePolicy) || {};
  const ios = os === 'ios';
  const purchases = sp.iosPurchases === 'external-link' ? 'external-link' : 'none';
  return {
    ios,
    // No buy buttons, no checkout links, no "upgrade" calls to action.
    noDigitalPurchases: ios && purchases === 'none',
    externalPurchaseLink: ios && purchases === 'external-link',
    hideTrading: ios && sp.iosShowTrading !== true,
  };
}

let cached = null;
function readExtra() {
  try {
    // eslint-disable-next-line global-require
    const Constants = require('expo-constants').default;
    return Constants?.expoConfig?.extra || {};
  } catch {
    return {};
  }
}

/** The policy for this running app (memoised). */
export function storePolicy() {
  if (!cached) cached = resolveStorePolicy({ os: Platform.OS, extra: readExtra() });
  return cached;
}

/** Test hook. */
export function __setStorePolicyForTests(p) {
  cached = p;
}

// Hosts and paths that are purchase mechanisms (ours or a payment processor).
const PURCHASE_HOSTS = [
  /(^|\.)whop\.com$/i,
  /(^|\.)checkout\.stripe\.com$/i,
  /(^|\.)buy\.stripe\.com$/i,
  /(^|\.)billing\.stripe\.com$/i,
  /(^|\.)paypal\.com$/i,
  /(^|\.)lemonsqueezy\.com$/i,
  /(^|\.)gumroad\.com$/i,
  /(^|\.)paddle\.com$/i,
];
const OUR_HOSTS = /(^|\.)(infinibotos\.com|infinibot-cloud\.netlify\.app|kinglyvault\.com|kinglyvault\.netlify\.app)$/i;
const PURCHASE_PATHS = /^\/(?:app\/)?(?:pricing|plans|upgrade|checkout|billing|buy|purchase|subscribe|licenses(?:\/|$)|marketplace\/purchased)/i;
const PURCHASE_QUERY = /[?&](?:plans|upgrade|checkout|buy)=1\b/i;

/** Pure: is this URL a purchase / checkout / upgrade page? */
export function isPurchaseUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/i.test(u.protocol)) return false;
  const host = u.hostname;
  if (PURCHASE_HOSTS.some((re) => re.test(host))) return true;
  // Our own sites: the pricing / checkout / upgrade pages. Gateway control-UI
  // pages (any host) with ?plans=1 / ?upgrade=1 open the upgrade modal.
  if (OUR_HOSTS.test(host) && PURCHASE_PATHS.test(u.pathname)) return true;
  if (PURCHASE_QUERY.test(u.search)) return true;
  return false;
}

/** Should the app refuse to open this URL under the current policy? */
export function blockedByStorePolicy(url, policy = storePolicy()) {
  if (policy.noDigitalPurchases && isPurchaseUrl(url)) return true;
  return Boolean(policy.hideTrading && isFinanceUrl(url));
}

// Plugins that are regulated finance (trading, crypto, signal copiers).
const FINANCE_PLUGIN_IDS = new Set(['infinitrade', 'solatrix', 'gold-desk', 'golddesk', 'vectorgames', 'copier']);
const FINANCE_PLUGIN_RE = /(trad(e|ing)|crypto|solana|wallet|copier|broker|forex|dex)/i;

/** Pure: is this plugin a finance/trading plugin? */
export function isFinancePlugin(p) {
  if (!p) return false;
  const id = String(p.id || '').toLowerCase();
  if (FINANCE_PLUGIN_IDS.has(id)) return true;
  return FINANCE_PLUGIN_RE.test(id);
}

/** Pure: drop the plugins the policy hides from a plugins.list result. */
export function filterPluginListForStore(list, policy = storePolicy()) {
  if (!list || !policy.hideTrading || !Array.isArray(list.plugins)) return list;
  return { ...list, plugins: list.plugins.filter((p) => !isFinancePlugin(p)) };
}

// Pages of those plugins, in the app and in the web app (Cloud serves it under /app).
const FINANCE_PATH = /^\/(?:app\/)?(?:infinitrade|solatrix|gold-?desk|vector-?games|copier)(?:[/?#]|$)/i;

/** Pure: a web-app path ('/infinitrade?section=signals') of a finance plugin. */
export function isFinancePath(path) {
  return typeof path === 'string' && FINANCE_PATH.test(path);
}

function isFinanceUrl(url) {
  try {
    const u = new URL(url);
    return /^https?:$/i.test(u.protocol) && isFinancePath(`${u.pathname}${u.search}`);
  } catch {
    return false;
  }
}

/** Pure: a launcher / navigation entry that opens a finance page. */
export function isFinanceEntry(entry) {
  if (!entry) return false;
  return entry.screen === 'InfinitradeScreen' || isFinancePlugin({ id: entry.pluginId })
    || isFinancePath(entry.webPath) || isFinancePath(entry.webFallback);
}

/** Drop finance entries from [{ title, items }] sections (iOS store build only). */
export function filterSectionsForStore(sections, policy = storePolicy()) {
  if (!policy.hideTrading) return sections;
  return sections
    .map((s) => ({ ...s, items: s.items.filter((it) => !isFinanceEntry(it)) }))
    .filter((s) => s.items.length);
}

// Grid panel types that are market data / trading.
export const FINANCE_PANEL_TYPES = new Set(['chart']);

/**
 * Script injected into the embedded control UI (WebView) on iOS. It marks
 * the document (`data-ios-app="1"`), hides buttons and links that sell
 * something (Buy · $X, Upgrade, Subscribe, Checkout, Get Pro …) and keeps
 * hiding them as the SPA re-renders. Navigation itself is also blocked
 * natively (onShouldStartLoadWithRequest + blockedByStorePolicy).
 */
export function buildPurchaseHideJS(policy = storePolicy()) {
  if (!policy.noDigitalPurchases) return '';
  const words = '^(buy|upgrade|subscribe|purchase|checkout|get pro|go pro|unlock|start (a )?(free )?trial|see plans|view plans|compare plans|pricing|add credits|buy credits|top ?up)\\b';
  return `(function(){try{
  var d=document.documentElement; d.setAttribute('data-ios-app','1');
  try{localStorage.setItem('infinibot.iosStoreBuild.v1','1');}catch(e){}
  var RE=new RegExp(${JSON.stringify(words)},'i');
  var PRICE=/\\$\\s?\\d/;
  var HREF=/whop\\.com|stripe\\.com|\\/(pricing|plans|upgrade|checkout|billing)(\\b|\\/)|[?&](plans|upgrade|checkout)=1/i;
  function txt(el){return (el.innerText||el.textContent||'').replace(/\\s+/g,' ').trim();}
  function scan(root){
    var els=(root||document).querySelectorAll('button,a,[role="button"],[role="link"]');
    for(var i=0;i<els.length;i++){var el=els[i]; if(el.__ibHidden) continue;
      var t=txt(el), h=el.getAttribute('href')||'';
      if((t&&t.length<48&&(RE.test(t)||(PRICE.test(t)&&/buy|\\/mo|per month|year/i.test(t))))||HREF.test(h)){
        el.__ibHidden=1; el.style.setProperty('display','none','important'); el.setAttribute('aria-hidden','true');}
    }
  }
  function boot(){scan(document); new MutationObserver(function(){scan(document);}).observe(document.body||d,{childList:true,subtree:true});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
}catch(e){}})(); true;`;
}
