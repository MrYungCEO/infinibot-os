// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
export interface StorageClient {
  call<T = unknown>(path: string, body: unknown): Promise<{ status: number; body: T }>;
}
export function storageClientFromEnv(): StorageClient | null {
  return null;
}
