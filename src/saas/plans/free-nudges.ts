// Open-source build stub: the real module is part of the hosted product (see LICENSING.md).
export type NudgeBuild = any;
export type NudgeConfig = any;
export const NUDGE_BUILDS: any[] = [];
export const DEFAULT_NUDGE_CONFIG: any = { enabled: false, builds: [] as any[] };
export function parseNudgeConfig(_raw: unknown): any {
  return { ...DEFAULT_NUDGE_CONFIG, builds: [] };
}
