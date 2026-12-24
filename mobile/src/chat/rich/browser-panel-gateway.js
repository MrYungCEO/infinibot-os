/**
 * The app's gateway event stream for the chat browser panel. Chat transcripts
 * only get `sendReq`; live frames arrive as gateway events, so the app root
 * registers the stable gateway here (App.js, next to usePluginSync).
 */
import { useEffect } from 'react';

let current = null;

export function useBrowserPanelGateway(gateway) {
  const subscribeEvent = gateway?.subscribeEvent;
  const sendReq = gateway?.sendReq;
  useEffect(() => {
    current = typeof subscribeEvent === 'function' ? { subscribeEvent, sendReq } : null;
    return () => {
      current = null;
    };
  }, [subscribeEvent, sendReq]);
}

/** { subscribeEvent, sendReq } or null before the app root registered it. */
export function browserPanelGateway() {
  return current;
}
