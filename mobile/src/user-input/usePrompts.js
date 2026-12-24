/** React binding for the agent-prompt store (user-input requests + approvals). */
import { useEffect, useSyncExternalStore } from 'react';

import { attachPromptGateway, getPromptState, subscribePrompts } from './user-input-store';

export function usePrompts() {
  return useSyncExternalStore(subscribePrompts, getPromptState, getPromptState);
}

/** Mount once (App root): (re)attaches on every connect so nothing is lost across reconnects. */
export function usePromptGateway(gateway) {
  const status = gateway?.status;
  useEffect(() => {
    attachPromptGateway(gateway);
    return () => attachPromptGateway(null);
    // gateway is a stable proxy (useStableGateway); status drives re-attach.
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
}
