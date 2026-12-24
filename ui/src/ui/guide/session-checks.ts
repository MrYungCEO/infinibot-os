/**
 * Browser-side completion checks for guide-engine steps (src/guides/types.ts
 * ClientCheck): clicked, field filled, element visible / gone, route, text.
 * DOM access goes through {@link CheckEnv} so this is unit-tested in node.
 */

import type { StepCheck } from "../../../../src/guides/types.js";
import { routeSatisfied } from "./runner";

export interface CheckEnv {
  query(selectors: string[]): Element | null;
  currentRoute(): string;
  /** Value of the form control at/inside `el` (null = no control). */
  valueOf(el: Element): string | null;
  textOf(el: Element): string;
}

export type CheckMemo = { seen?: boolean };

/** true = done, false = not yet, null = needs a user event (click / manual / gateway). */
export function evaluateClientCheck(check: StepCheck, element: Element | null, env: CheckEnv, memo: CheckMemo = {}): boolean | null {
  switch (check.kind) {
    case "manual":
    case "state":
    case "click":
      return null;
    case "filled": {
      const el = check.selector ? env.query([check.selector]) : element;
      if (!el) return false;
      const v = env.valueOf(el);
      return v !== null && v.trim().length >= (check.minLength ?? 1);
    }
    case "visible":
      return env.query([check.selector]) !== null;
    case "gone": {
      const here = env.query([check.selector]) !== null;
      if (here) memo.seen = true;
      return !here && memo.seen === true;
    }
    case "route":
      return routeSatisfied(env.currentRoute(), check.route);
    case "text": {
      const el = check.selector ? env.query([check.selector]) : element;
      if (!el) return false;
      try {
        return new RegExp(check.match, "i").test(env.textOf(el));
      } catch {
        return env.textOf(el).toLowerCase().includes(check.match.toLowerCase());
      }
    }
  }
}

/** Short "what I'm waiting for" line for the callout. */
export function waitingLabel(check: StepCheck): string | null {
  switch (check.kind) {
    case "manual":
      return null;
    case "click":
      return "Click the highlighted control to continue";
    case "filled":
      return "Fill this in — I move on as soon as it has a value";
    case "state":
      return "I move on as soon as InfiniBot sees it working";
    default:
      return "I move on as soon as it's done";
  }
}
