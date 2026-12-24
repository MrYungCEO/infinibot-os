// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
export interface OpsReporter {
  recordAgentMemoryStopped(k: unknown): void;
  recordMemoryLow(...a: any[]): void;
  [k: string]: any;
}
export function getOpsReporter(): OpsReporter | null {
  return null;
}
export function startOpsReporter(): void {}
