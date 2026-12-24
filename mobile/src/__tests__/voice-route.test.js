/**
 * Voice opens the InfiniBot call page (local voice by default, or the user's
 * own provider keys). Old infinibot://robovoice links land there too.
 */
import { resolveDeepLink } from '../navigation/deep-links';
import {
  SCREEN_SECTIONS,
  SCREEN_ROUTES,
  VOICE_ENTRY,
  navigateToScreen,
  openVoice,
  isRoutable,
} from '../navigation/screen-registry';

function recorder() {
  const calls = [];
  return { calls, nav: { navigate: (...a) => calls.push(a) } };
}

describe('voice routes to the InfiniBot call page', () => {
  test.each(['infinibot://voice', 'infinibot://call'])('%s -> InfiniCallModal', (link) => {
    const r = resolveDeepLink(link);
    expect(r.screen).toBe('InfiniCallScreen');
    const { calls, nav } = recorder();
    expect(navigateToScreen(nav, r)).toBe(true);
    expect(calls).toEqual([['InfiniCallModal', expect.any(Object)]]);
  });

  test('old infinibot://robovoice links open the call page', () => {
    expect(resolveDeepLink('infinibot://robovoice').screen).toBe('InfiniCallScreen');
  });

  test('catalogue has exactly one voice item and it is the call page', () => {
    const items = SCREEN_SECTIONS.flatMap((s) => s.items);
    const voice = items.filter((e) => e.key === 'voice');
    expect(voice).toEqual([VOICE_ENTRY]);
    expect(VOICE_ENTRY.screen).toBe('InfiniCallScreen');
    expect(SCREEN_ROUTES.InfiniCallScreen).toBe('InfiniCallModal');
    expect(isRoutable(VOICE_ENTRY)).toBe(true);
    expect(items.some((e) => e.webPath === '/voice')).toBe(false);
  });

  test('openVoice() (dock / terminal / chat / glasses buttons) opens the call page', () => {
    const { calls, nav } = recorder();
    expect(openVoice(nav)).toBe(true);
    expect(calls).toEqual([['InfiniCallModal', { gateway: undefined }]]);
  });

  test('a legacy VoiceCallScreen entry is not routable', () => {
    const { calls, nav } = recorder();
    expect(isRoutable({ screen: 'VoiceCallScreen' })).toBe(false);
    expect(navigateToScreen(nav, { screen: 'VoiceCallScreen' })).toBe(false);
    expect(calls).toEqual([]);
  });
});
