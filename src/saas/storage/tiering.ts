// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
export async function ensureLocal(_path: string | null | undefined): Promise<void> {}
export function isArchivedElsewhere(_path: string): boolean {
  return false;
}
export function storageErrorMessage(_err: unknown): string | null {
  return null;
}
export interface TierEngine {
  pass(o: { aggressive?: boolean; maxFiles?: number }): Promise<unknown>;
  isArchived(p: string): boolean;
}
export function tierEngine(): TierEngine | null {
  return null;
}
