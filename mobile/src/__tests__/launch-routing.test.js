import {
  DEFAULT_TAB, DEFAULT_ROUTE, ALERT_DETAIL_ROUTE, ALERTS_LIST_ROUTE, HANDLED_PUSH_KEY,
  launchLinkFromUrl, fallbackRouteForUnknownLink, pushResponseKey, createPushTapGate,
  alertFromPushResponse, alertFromPayload, routeForAlertTap, closeAlertRoute,
} from '../navigation/launch-routing';
import {
  openAlert, setAlertHandler, openDeepLink, setDeepLinkHandler, __resetDispatcherForTests,
} from '../navigation/deep-link-dispatcher';
import { PLUGINS } from './fixtures-plugins';

const fs = require('fs');
const path = require('path');

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    getItem: jest.fn(async (k) => (m.has(k) ? m.get(k) : null)),
    setItem: jest.fn(async (k, v) => { m.set(k, v); }),
  };
}

function pushResp(id, { date = 1730700000000, data = {}, title = 'Build failed', body = 'coder run r1 failed' } = {}) {
  return {
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: { date, request: { identifier: id, content: { title, body, data } } },
  };
}

describe('default route', () => {
  test('the app lands on Chat', () => {
    expect(DEFAULT_TAB).toBe('Chat');
    expect(DEFAULT_ROUTE).toEqual({ name: 'MainTabs', params: { screen: 'Chat' } });
  });

  test('App.js wires Chat as the initial tab and MainTabs as the initial stack route', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../App.js'), 'utf8');
    expect(src).toMatch(/<Tab\.Navigator[\s\S]{0,200}initialRouteName=\{DEFAULT_TAB\}/);
    expect(src).toMatch(/<Stack\.Navigator initialRouteName="MainTabs"/);
    // Chat is also the first declared tab (react-navigation's fallback).
    const tabs = [...src.matchAll(/<Tab\.Screen\s+name="([^"]+)"/g)].map((m) => m[1]);
    expect(tabs[0]).toBe('Chat');
  });

  test('nothing in App.js routes to the Alerts list on its own', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../App.js'), 'utf8');
    // The only mention is the screen declaration itself.
    const navs = src.match(/navigate\(\s*['"]NotificationsModal['"]/g) || [];
    expect(navs).toHaveLength(0);
  });

  test('unknown links fall back to Chat, not Alerts', () => {
    expect(fallbackRouteForUnknownLink()).toEqual(DEFAULT_ROUTE);
    expect(fallbackRouteForUnknownLink().name).not.toBe(ALERTS_LIST_ROUTE);
  });
});

describe('launchLinkFromUrl (cold start URL)', () => {
  const native = (u) => launchLinkFromUrl(u, { platform: 'ios', plugins: PLUGINS });
  const web = (u) => launchLinkFromUrl(u, { platform: 'web', plugins: PLUGINS });

  test.each([
    [null], [''], ['   '],
    ['exp://192.168.1.20:8081'],
    ['exp://u.expo.dev/abc?runtime-version=1'],
    ['exps://u.expo.dev/abc'],
    ['exp+infinibot://expo-development-client/?url=http%3A%2F%2F192.168.1.20%3A8081'],
    ['infinibot://'],
    ['infinibot:///'],
    ['infinibot://definitely-not-a-screen'],
    ['javascript:alert(1)'],
  ])('native %p stays on Chat', (u) => expect(native(u)).toBeNull());

  test.each([
    ['https://gw.example.com/mobile-web/'],
    ['https://gw.example.com/mobile-web/index.html?token=x'],
    ['https://app.example.com/app'],
    ['https://gw.example.com/m/'],
    ['https://gw.example.com/m/nope-not-real'],
  ])('web %p stays on Chat', (u) => expect(web(u)).toBeNull());

  test.each([
    ['infinibot://chat/agent%3Amain%3Ax'],
    ['infinibot://approvals/a1'],
    ['infinibot://board/task/t1'],
    ['exp://192.168.1.20:8081/--/runs/r1'],
  ])('native %p is a real link', (u) => expect(native(u)).toBe(u));

  test('web /m/<route> is a real link', () => {
    expect(web('https://gw.example.com/m/approvals/a1')).toBe('https://gw.example.com/m/approvals/a1');
  });

  test('an explicit notifications link is honoured (the user asked for Alerts)', () => {
    expect(native('infinibot://notifications')).toBe('infinibot://notifications');
  });
});

describe('push tap gate', () => {
  test('pushResponseKey is stable and null without an identifier', () => {
    expect(pushResponseKey(pushResp('n1'))).toBe(pushResponseKey(pushResp('n1')));
    expect(pushResponseKey(pushResp('n1'))).not.toBe(pushResponseKey(pushResp('n2')));
    expect(pushResponseKey(null)).toBeNull();
    expect(pushResponseKey({ notification: { request: {} } })).toBeNull();
  });

  test('a new tap is handled once even if replay + listener both see it', async () => {
    const st = memStorage();
    const gate = createPushTapGate(st);
    expect(await gate.shouldHandle(pushResp('n1'))).toBe(true);
    expect(await gate.shouldHandle(pushResp('n1'))).toBe(false);
    expect(st.m.get(HANDLED_PUSH_KEY)).toBe(pushResponseKey(pushResp('n1')));
  });

  test('cold start does NOT replay a tap from a previous launch', async () => {
    const st = memStorage({ [HANDLED_PUSH_KEY]: pushResponseKey(pushResp('old')) });
    const nextLaunch = createPushTapGate(st);
    expect(await nextLaunch.shouldHandle(pushResp('old'))).toBe(false);
    expect(await nextLaunch.shouldHandle(pushResp('new'))).toBe(true);
  });

  test('a storage failure still handles a fresh tap', async () => {
    const gate = createPushTapGate({ getItem: async () => { throw new Error('x'); }, setItem: async () => { throw new Error('y'); } });
    expect(await gate.shouldHandle(pushResp('n9'))).toBe(true);
  });

  test('no response → nothing to open', async () => {
    expect(await createPushTapGate(memStorage()).shouldHandle(null)).toBe(false);
  });
});

describe('alert taps open their own sheet', () => {
  test('push response → alert with title/body/deep link', () => {
    const a = alertFromPushResponse(pushResp('n1', { data: { deepLink: 'infinibot://runs/r1', severity: 'error', notificationId: 'hist-1' } }));
    expect(a).toMatchObject({ id: 'hist-1', title: 'Build failed', body: 'coder run r1 failed', deepLink: 'infinibot://runs/r1', severity: 'error' });
  });

  test('banner item keeps its link and drops banner-only fields', () => {
    const a = alertFromPayload({ _bannerId: 3, title: 'x', link: { deepLink: 'infinibot://board' }, type: 'kanban' });
    expect(a._bannerId).toBeUndefined();
    expect(a).toMatchObject({ deepLink: 'infinibot://board', category: 'kanban' });
  });

  test('routeForAlertTap targets the detail sheet, never the list', () => {
    const r = routeForAlertTap({ id: 'a', title: 't' });
    expect(r.name).toBe(ALERT_DETAIL_ROUTE);
    expect(r.name).not.toBe(ALERTS_LIST_ROUTE);
    expect(r.params.notification).toMatchObject({ id: 'a', title: 't' });
  });

  test('closing the sheet returns to Chat when there is nothing to go back to', () => {
    expect(closeAlertRoute(false)).toEqual(DEFAULT_ROUTE);
    expect(closeAlertRoute(true)).toEqual({ back: true });
  });

  test('App.js gives the alert sheet its own full-screen opaque presentation', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../App.js'), 'utf8');
    expect(src).toMatch(/name="NotificationDetailModal"[^>]*presentation: 'fullScreenModal'/);
    // The opaque page comes from the shared frame every stack screen gets.
    expect(src).toMatch(/<Stack\.Navigator initialRouteName="MainTabs" screenLayout=\{stackLayout\}/);
  });
});

describe('alert dispatcher queue', () => {
  beforeEach(() => __resetDispatcherForTests());

  test('alerts tapped before the navigator is ready are queued then opened', () => {
    expect(openAlert({ id: 'early' })).toBe(false);
    const seen = [];
    setAlertHandler((a) => seen.push(a.id));
    expect(seen).toEqual(['early']);
    expect(openAlert({ id: 'later' })).toBe(true);
    expect(seen).toEqual(['early', 'later']);
  });

  test('alert queue is separate from the deep-link queue', () => {
    openDeepLink('infinibot://board');
    const alerts = [];
    setAlertHandler((a) => alerts.push(a));
    expect(alerts).toHaveLength(0);
    const links = [];
    setDeepLinkHandler((l) => links.push(l));
    expect(links).toEqual(['infinibot://board']);
  });

  test('openAlert ignores junk', () => {
    expect(openAlert(null)).toBe(false);
    expect(openAlert('x')).toBe(false);
  });
});
