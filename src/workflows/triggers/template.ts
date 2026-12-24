/**
 * Minimal `{{path.to.value}}` templating over a scope object.
 * Uses the same own-property path reader as the condition evaluator, so a
 * template can never reach prototypes or call anything.
 */

import { getPath } from "./conditions.js";

const TEMPLATE_RE =
  /\{\{\s*([A-Za-z_$][\w$]*(?:(?:\.[\w$-]+)|(?:\[\d+\])|(?:\[["'][^"'\]]*["']\]))*)\s*\}\}/g;

function stringify(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return "";
    }
  }
  return String(v);
}

/**
 * Replace `{{a.b}}` placeholders. Placeholders whose root is not in `scope`
 * are left untouched (so unrelated `{{input}}` style tokens survive).
 */
export function renderTemplate(template: string, scope: Record<string, unknown>): string {
  return template.replace(TEMPLATE_RE, (whole, expr: string) => {
    const root = expr.split(/[.[]/, 1)[0];
    if (!Object.prototype.hasOwnProperty.call(scope, root)) return whole;
    try {
      return stringify(getPath(scope, expr));
    } catch {
      return whole;
    }
  });
}
