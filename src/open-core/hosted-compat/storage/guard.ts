// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
export interface Volume {
  usedBytes: number;
  totalBytes?: number;
  freeBytes?: number;
}
export interface StorageGuard {
  quota: unknown;
  report(): Promise<unknown>;
  view(): Record<string, unknown>;
  emergency(reason: string): Promise<unknown> | void;
}
export function startStorageGuard(): StorageGuard | null {
  return null;
}
export function storageGuard(): StorageGuard | null {
  return null;
}
export function statVolume(_dir: string): Volume | null {
  return null;
}
export function storageSettingsUrl(): string {
  return "";
}
