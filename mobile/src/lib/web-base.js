/**
 * web-base — the https address the in-app browser should load the web app from.
 * Pure apart from the injected `fetchImpl`; tested in src/__tests__/web-base.test.js.
 *
 *   resolveWebBase({ wsUrl, altUrls, sendReq, cloud, cloudWebUrl, headers, fetchImpl })
 *     → { base, prefix, wsUrl, cloud, limited, secureUrl?, fix? }
 *
 * Why not simply ws→http: the gateway only admits its web app from a secure
 * page (https), from localhost, or from a *.ts.net name, and iOS blocks plain
 * http outside the user's own network. So for a plain-http gateway we look for
 * its private https name (connection/secure-address.js) and prefer, in order:
 *   1. https://<machine>.<tailnet>.ts.net, once it is known to be this gateway
 *   2. http://<machine>.<tailnet>.ts.net:18789
 *   3. the address we have, flagged `limited`; `fix` says what would help
 *
 * InfiniBot Cloud: the tenant's gateway does not serve the web app; it lives on
 * the cloud site under /app and signs in with its own session.
 */
import { wsToHttp } from './web-auth-seed';
import { findSecureAddress } from '../connection/secure-address';
import { reachGateway } from '../connection/probe';

export const DEFAULT_CLOUD_WEB_URL = 'https://cloud.infinibotos.com';

/** scheme://host[:port] of any ws/http URL (drops a path such as the cloud's /ws). */
export function originOnly(url) {
  const m = /^(https?:\/\/[^/?#]+)/i.exec(wsToHttp(String(url || '').trim()));
  if (!m) return '';
  return m[1].replace(/^(https:\/\/.*):443$/i, '$1').replace(/^(http:\/\/.*):80$/i, '$1');
}

const hostOf = (origin) => {
  const a = origin.replace(/^https?:\/\//i, '');
  return (a.startsWith('[') ? a.slice(0, a.indexOf(']') + 1) : a.replace(/:\d+$/, '')).toLowerCase();
};
const isTailnetName = (origin) => /\.ts\.net$/.test(hostOf(origin));
const isLoopback = (origin) => /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostOf(origin));
const isHttps = (origin) => /^https:/i.test(origin);

/** http(s)://host → ws(s)://host, the gateway URL the page itself must use. */
export function wsForBase(base) {
  return base.replace(/^http/i, 'ws');
}

async function getJson(fetchImpl, url, headers, timeoutMs) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = setTimeout(() => ctl?.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: headers || {}, ...(ctl ? { signal: ctl.signal } : {}) });
    return { ok: res.ok, body: res.ok ? await res.json().catch(() => null) : null };
  } catch {
    return { ok: false, body: null };
  } finally {
    clearTimeout(t);
  }
}

export async function resolveWebBase({
  wsUrl, altUrls, sendReq, cloud = false, cloudWebUrl, headers,
  fetchImpl = globalThis.fetch, reach = reachGateway, timeoutMs = 4000,
} = {}) {
  if (cloud) {
    const base = originOnly(cloudWebUrl) || DEFAULT_CLOUD_WEB_URL;
    return { base, prefix: '/app', wsUrl: null, cloud: true, limited: false };
  }
  const base = originOnly(wsUrl);
  if (!base) return null;
  const use = (b, limited = false) => ({ base: b, prefix: '', wsUrl: wsForBase(b), cloud: false, limited });
  if (isHttps(base) || isLoopback(base)) return use(base);

  const fix = await findSecureAddress({
    altUrls,
    sendReq,
    reach,
    // The saved address already holds this credential; the answer is only a name to check.
    pairingInfo: async () => (await getJson(fetchImpl, `${base}/api/pairing/info`, headers, timeoutMs)).body,
  });
  if (fix.state === 'ready') return { ...use(originOnly(fix.url)), secureUrl: fix.url };
  if (isTailnetName(base)) return { ...use(base), fix };
  if (fix.direct && (await reach(fix.direct).catch(() => null))?.ok) return { ...use(originOnly(fix.direct)), fix };
  return { ...use(base, true), fix };
}

/** Full URL of a web-app path on a resolved base. */
export function webPageUrl(cfg, path) {
  const raw = String(path || '/dashboard');
  const p = raw.startsWith('/') ? raw : `/${raw}`;
  return `${cfg.base}${cfg.prefix || ''}${p}`;
}

/** The web-app path of a URL on this base ('/mesh?x=1'), or null for another site. */
export function pathFromUrl(cfg, url) {
  const u = String(url || '');
  if (!cfg || originOnly(u).toLowerCase() !== cfg.base.toLowerCase()) return null;
  let p = u.slice(cfg.base.length).replace(/#.*$/, '') || '/';
  if (cfg.prefix && (p === cfg.prefix || p.startsWith(`${cfg.prefix}/`) || p.startsWith(`${cfg.prefix}?`))) p = p.slice(cfg.prefix.length) || '/';
  return p.startsWith('/') ? p : `/${p}`;
}

/**
 * What to do with a top-level navigation inside the browser:
 *   'stay'      same site (and the sign-in pages of InfiniBot Cloud)
 *   'external'  another website, mailto:, tel: … → the phone's own app
 *   'block'     javascript:, file:, intent: …
 */
export function navigationPolicy(cfg, url) {
  const u = String(url || '');
  if (/^(about:blank|about:srcdoc|blob:|data:)/i.test(u)) return 'stay';
  if (/^(mailto|tel|sms):/i.test(u)) return 'external';
  if (!/^https?:\/\//i.test(u)) return 'block';
  if (!cfg) return 'external';
  const origin = originOnly(u).toLowerCase();
  if (origin === cfg.base.toLowerCase()) return 'stay';
  // Cloud sign-in runs on the account host and the Google / Apple / GitHub pages it redirects through.
  if (cfg.cloud && isHttps(origin) && (
    /(^|\.)(infinibotos\.com|clerk\.accounts\.dev|accounts\.dev|clerk\.com|kinglyvault\.com)$/.test(hostOf(origin))
    || /^(accounts\.google\.com|appleid\.apple\.com|github\.com)$/.test(hostOf(origin))
  )) return 'stay';
  return 'external';
}

const PAGE_BRIDGE = `(function(){
  if(window.__ibBrowser)return;window.__ibBrowser=1;
  var post=function(m){try{var s=JSON.stringify(m);
    if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(s);
    else if(window.parent!==window)window.parent.postMessage({ibBrowser:s},location.origin);}catch(e){}};
  var last='';
  var tell=function(){var k=location.href+'|'+document.title;if(k===last)return;last=k;
    post({type:'nav',url:location.href,title:document.title});};
  ['pushState','replaceState'].forEach(function(n){var f=history[n];
    history[n]=function(){var r=f.apply(this,arguments);setTimeout(tell,0);return r;};});
  addEventListener('popstate',function(){setTimeout(tell,0);});
  setInterval(tell,1500);tell();

  // Pull to refresh. The web app scrolls inner panes, not the document, so the
  // WebView's own refresh control would fire in the middle of a list.
  var y0=0,x0=0,on=false,dy=0,tip=null;
  var skip='canvas,svg,iframe,video,textarea,input,select,[contenteditable],[draggable=true],.xterm,[role=slider]';
  var atTop=function(path){for(var i=0;i<path.length;i++){var n=path[i];
    if(n&&n.nodeType===1){if(n.matches&&n.matches(skip))return false;if(n.scrollTop>0)return false;}}return true;};
  var drop=function(){on=false;dy=0;if(tip){tip.remove();tip=null;}};
  addEventListener('touchstart',function(e){drop();
    if(e.touches.length!==1||e.touches[0].clientY>innerHeight*0.45)return;
    if(!atTop(e.composedPath?e.composedPath():[e.target]))return;
    y0=e.touches[0].clientY;x0=e.touches[0].clientX;on=true;},{passive:true,capture:true});
  addEventListener('touchmove',function(e){if(!on)return;
    dy=e.touches[0].clientY-y0;var dx=Math.abs(e.touches[0].clientX-x0);
    if(e.touches.length!==1||dy<-6||(dx>24&&dx>dy)){drop();return;}
    if(dy>36){if(!tip){tip=document.createElement('div');
      tip.setAttribute('style','position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border-radius:18px;background:rgba(20,20,24,.94);border:1px solid rgba(212,175,55,.5);color:#f4d77a;font:600 13px system-ui;pointer-events:none');
      document.body.appendChild(tip);}
      tip.textContent=dy>120?'Release to refresh':'Pull to refresh';}
  },{passive:true,capture:true});
  addEventListener('touchend',function(){var go=on&&dy>120;drop();if(go)post({type:'refresh'});},{passive:true,capture:true});
  addEventListener('touchcancel',drop,{passive:true,capture:true});
})(); true;`;

/** Runs in the page: reports the current address and adds pull to refresh. */
export function pageBridgeJS() {
  return PAGE_BRIDGE;
}

/** A message from pageBridgeJS, or null. */
export function parsePageMessage(raw) {
  try {
    const m = JSON.parse(typeof raw === 'string' ? raw : raw?.ibBrowser);
    if (m?.type === 'refresh') return { type: 'refresh' };
    if (m?.type === 'nav' && typeof m.url === 'string') return { type: 'nav', url: m.url, title: typeof m.title === 'string' ? m.title : '' };
  } catch { /* not ours */ }
  return null;
}
