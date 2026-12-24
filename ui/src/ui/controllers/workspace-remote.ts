// chat.send routing for workspaces bound to a federation device.
/** chat.send params that run the agent turn ON the workspace's device, in its folder. */
export function remoteChatParams(
  w: { path: string; peerId?: string } | null | undefined,
): { nodeId?: string; workspaceCwd?: string } {
  if (!w?.peerId) return {};
  return { nodeId: w.peerId, workspaceCwd: w.path };
}
