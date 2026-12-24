// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
export async function runTenantJanitor(
  _dir: string,
  _o: { aggressive?: boolean } = {},
): Promise<{ freedBytes: number; removed: string[]; checkpointed: number }> {
  return { freedBytes: 0, removed: [], checkpointed: 0 };
}
