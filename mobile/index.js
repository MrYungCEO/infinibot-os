import './src/i18n/install-native';
import { registerRootComponent } from 'expo';

import App from './App';

// Voice runs through the gateway's /api/voice routes (the call page), so the
// app installs no LiveKit/WebRTC globals for a native call.

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
