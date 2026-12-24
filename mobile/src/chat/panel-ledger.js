/**
 * panel-ledger — chat cards from tools a CLI brain called over MCP. The gateway
 * returns them as chat.history `panels` (src/chat-panels/session-ledger.ts);
 * mergeLedgerPanels splices them into the messages by time as synthetic
 * toolResult messages that buildTurns renders as cards.
 */
function msgTs(m) {
  const v = m?.timestamp ?? m?.ts ?? m?.createdAt;
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string') {
    const n = Date.parse(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Merge chat.history's `panels` (the gateway's panel ledger) into `messages`
 * by timestamp as synthetic toolResult messages, which buildTurns renders as
 * cards. Display-only; mirrors mergeHistoryPanels in src/shared/chat-panels.
 */
export function mergeLedgerPanels(messages, panels) {
  if (!Array.isArray(panels) || panels.length === 0) return messages;
  const firstTs = messages.map(msgTs).find((t) => t !== null) ?? 0;
  const have = new Set(messages.map((m) => JSON.stringify(m?.content ?? '')).filter((t) => t.includes('chatPanel')));
  const fresh = panels
    .filter((p) => p && p.ref && p.ref.v === 1 && p.ts >= firstTs - 1000 && ![...have].some((h) => h.includes(p.ref.panelId)))
    .sort((a, b) => a.ts - b.ts);
  if (!fresh.length) return messages;
  const out = [...messages];
  for (const p of fresh) {
    const synthetic = {
      role: 'toolResult',
      toolName: p.tool || p.ref.kind,
      toolCallId: `ledger-${p.ref.panelId}`,
      content: [{ type: 'text', text: JSON.stringify({ chatPanel: p.ref }) }],
      timestamp: p.ts,
      synthetic: 'panel',
    };
    let at = out.length;
    for (let i = out.length - 1; i >= 0; i--) {
      const t = msgTs(out[i]);
      if (t !== null && t <= p.ts) { at = i + 1; break; }
      if (i === 0) at = 0;
    }
    // CLI transcripts stamp the user message when the turn ends, so a card made
    // during that turn sorts before its own question — keep it after the question.
    if (out[at]?.role === 'user') at += 1;
    out.splice(at, 0, synthetic);
  }
  return out;
}


/** Wrap sendReq so chat.history pages come back with ledger cards merged in. */
export function withLedgerPanels(sendReq) {
  if (typeof sendReq !== 'function') return sendReq;
  return async (method, params) => {
    const res = await sendReq(method, params);
    if (method !== 'chat.history' || !res || !Array.isArray(res.panels) || !res.panels.length) return res;
    return { ...res, messages: mergeLedgerPanels(Array.isArray(res.messages) ? res.messages : [], res.panels) };
  };
}
