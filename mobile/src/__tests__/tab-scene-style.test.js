jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('../lib/layout/use-layout', () => ({ SceneFrame: ({ children }) => children }));

import { tabSceneStyle } from '../components/ScreenErrorBoundary';

const screen = (key, index) => ({
  route: { key },
  navigation: { getState: () => ({ index, routes: [{ key: 'chat' }, { key: 'agents' }, { key: 'tasks' }] }) },
});

describe('tabSceneStyle', () => {
  it('on web paints only the current tab', () => {
    const hidden = (index) => ['chat', 'agents', 'tasks'].filter((k) => tabSceneStyle(screen(k, index), 'web')?.display === 'none');
    expect(hidden(1)).toEqual(['chat', 'tasks']);
    expect(hidden(2)).toEqual(['chat', 'agents']);
  });

  it('leaves native tabs to the native screens', () => {
    expect(tabSceneStyle(screen('chat', 2), 'ios')).toBeUndefined();
    expect(tabSceneStyle(screen('chat', 2), 'android')).toBeUndefined();
  });
});
