/** Learning entries in the sidebar: this build only has the guided tours, so the setting is fixed. */
export type LearningMode = "on" | "light";
export function learningMode(): LearningMode {
  return "on";
}
