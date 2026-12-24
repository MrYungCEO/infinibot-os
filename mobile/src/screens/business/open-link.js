import { Linking } from 'react-native';

export const openLink = (store, url) => Linking.openURL(url).catch(() => store.toast('Nothing on this phone can open that link', 'err'));
