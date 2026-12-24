/**
 * Chat threads whose CLI turn is running with InfiniBot's tools attached.
 *
 * The CLI's reply already lists its tool calls (`cliTools`), so agent-tools.ts
 * must not also write each one into the thread as a message of its own.
 */
const running = new Map<string, number>();

export function cliThreadStarted(sessionKey: string): () => void {
  const key = sessionKey.toLowerCase();
  running.set(key, (running.get(key) ?? 0) + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const left = (running.get(key) ?? 1) - 1;
    if (left > 0) running.set(key, left);
    else running.delete(key);
  };
}

export function isCliThreadRunning(sessionKey: string): boolean {
  return running.has(sessionKey.toLowerCase());
}
