/**
 * Trigger condition evaluator.
 *
 *  1. Condition builder: rules on payload fields combined with AND/OR groups.
 *  2. Safe expression language: a tiny hand-written tokenizer + recursive
 *     descent parser + tree-walking interpreter. It never calls `eval`, never
 *     builds a `Function`, never touches prototypes (own properties only), and
 *     only knows a fixed whitelist of helper functions. Anything else is a
 *     parse error, so code like `process.exit()` or `constructor.constructor`
 *     is rejected before it is evaluated.
 */

import type { ConditionGroup, ConditionRule, TriggerFilter } from "./types.js";

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_REGEX_SOURCE = 500;
const MAX_REGEX_INPUT = 10_000;
const MAX_EXPRESSION_LENGTH = 2_000;
const MAX_DEPTH = 32;

// ── Path access ──────────────────────────────────────────────────────

/** Split `a.b[0]["c d"]` into segments. Throws on forbidden keys. */
export function parsePath(path: string): string[] {
  const out: string[] = [];
  const re = /([^.[\]]+)|\[(\d+)\]|\[["']([^"']*)["']\]/g;
  let m: RegExpExecArray | null;
  const trimmed = path.trim();
  while ((m = re.exec(trimmed))) {
    const seg = m[1] ?? m[2] ?? m[3] ?? "";
    if (FORBIDDEN_KEYS.has(seg)) throw new Error(`forbidden path segment "${seg}"`);
    out.push(seg);
  }
  return out;
}

/** Read a dotted path from a value using own properties only. */
export function getPath(root: unknown, path: string | string[]): unknown {
  const segs = Array.isArray(path) ? path : parsePath(path);
  let cur: unknown = root;
  for (const seg of segs) {
    if (cur === null || cur === undefined) return undefined;
    if (FORBIDDEN_KEYS.has(seg)) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx)) {
        if (seg === "length") {
          cur = cur.length;
          continue;
        }
        return undefined;
      }
      cur = cur[idx];
      continue;
    }
    if (typeof cur === "object") {
      if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
      cur = (cur as Record<string, unknown>)[seg];
      continue;
    }
    if (typeof cur === "string" && seg === "length") {
      cur = cur.length;
      continue;
    }
    return undefined;
  }
  return cur;
}

// ── Rule evaluation ──────────────────────────────────────────────────

function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof v === "boolean") return v ? 1 : 0;
  return null;
}

function toText(v: unknown): string {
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

function looseEquals(a: unknown, b: unknown, ignoreCase: boolean): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null && (typeof a === "number" || typeof b === "number")) {
    return na === nb;
  }
  if (typeof a === "boolean" || typeof b === "boolean") {
    return toText(a).toLowerCase() === toText(b).toLowerCase();
  }
  const sa = toText(a);
  const sb = toText(b);
  return ignoreCase ? sa.toLowerCase() === sb.toLowerCase() : sa === sb;
}

function containsValue(hay: unknown, needle: unknown, ignoreCase: boolean): boolean {
  if (Array.isArray(hay)) return hay.some((h) => looseEquals(h, needle, ignoreCase));
  const h = toText(hay);
  const n = toText(needle);
  return ignoreCase ? h.toLowerCase().includes(n.toLowerCase()) : h.includes(n);
}

export function safeRegexTest(pattern: string, input: unknown, ignoreCase = false): boolean {
  if (pattern.length > MAX_REGEX_SOURCE) throw new Error("regex too long");
  const re = new RegExp(pattern, ignoreCase ? "i" : "");
  return re.test(toText(input).slice(0, MAX_REGEX_INPUT));
}

function compareNumbers(a: unknown, b: unknown, fn: (x: number, y: number) => boolean): boolean {
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null) return fn(na, nb);
  // Fall back to ISO date / string ordering.
  if (typeof a === "string" && typeof b === "string") {
    const da = Date.parse(a);
    const db = Date.parse(b);
    if (!Number.isNaN(da) && !Number.isNaN(db)) return fn(da, db);
    return fn(a.localeCompare(b), 0);
  }
  return false;
}

export function evaluateRule(rule: ConditionRule, payload: unknown): boolean {
  let actual: unknown;
  try {
    actual = getPath(payload, rule.field);
  } catch {
    return false;
  }
  const ic = rule.ignoreCase === true;
  const expected = rule.value;
  switch (rule.op) {
    case "equals":
      return looseEquals(actual, expected, ic);
    case "not_equals":
      return !looseEquals(actual, expected, ic);
    case "contains":
      return containsValue(actual, expected, ic);
    case "not_contains":
      return !containsValue(actual, expected, ic);
    case "regex":
      try {
        return safeRegexTest(toText(expected), actual, ic);
      } catch {
        return false;
      }
    case "gt":
      return compareNumbers(actual, expected, (a, b) => a > b);
    case "gte":
      return compareNumbers(actual, expected, (a, b) => a >= b);
    case "lt":
      return compareNumbers(actual, expected, (a, b) => a < b);
    case "lte":
      return compareNumbers(actual, expected, (a, b) => a <= b);
    case "exists":
      return actual !== undefined;
    case "not_exists":
      return actual === undefined;
    case "is_empty":
      return isEmptyValue(actual);
    case "is_not_empty":
      return !isEmptyValue(actual);
    default:
      return false;
  }
}

function isGroup(node: ConditionRule | ConditionGroup): node is ConditionGroup {
  return Array.isArray((node as ConditionGroup).rules);
}

export function evaluateGroup(group: ConditionGroup, payload: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return false;
  const rules = group.rules ?? [];
  let result: boolean;
  if (rules.length === 0) {
    result = true;
  } else if (group.combinator === "or") {
    result = rules.some((r) =>
      isGroup(r) ? evaluateGroup(r, payload, depth + 1) : evaluateRule(r, payload),
    );
  } else {
    result = rules.every((r) =>
      isGroup(r) ? evaluateGroup(r, payload, depth + 1) : evaluateRule(r, payload),
    );
  }
  return group.not ? !result : result;
}

// ── Safe expression language ─────────────────────────────────────────

export class ExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExpressionError";
  }
}

type Tok =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "id"; v: string }
  | { t: "op"; v: string }
  | { t: "eof" };

const OPERATORS = [
  "===",
  "!==",
  "==",
  "!=",
  ">=",
  "<=",
  "&&",
  "||",
  ">",
  "<",
  "!",
  "(",
  ")",
  ".",
  "[",
  "]",
  ",",
];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "-" && /[0-9]/.test(src[i + 1] ?? "") && isUnaryContext(out))) {
      let j = i + 1;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      const n = Number(src.slice(i, j));
      if (!Number.isFinite(n)) throw new ExpressionError(`bad number at ${i}`);
      out.push({ t: "num", v: n });
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = "";
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\\" && j + 1 < src.length) {
          s += src[j + 1];
          j += 2;
          continue;
        }
        s += src[j];
        j++;
      }
      if (j >= src.length) throw new ExpressionError("unterminated string");
      out.push({ t: "str", v: s });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      out.push({ t: "id", v: src.slice(i, j) });
      i = j;
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExpressionError(`unexpected character "${c}" at ${i}`);
    out.push({ t: "op", v: op });
    i += op.length;
  }
  out.push({ t: "eof" });
  return out;
}

function isUnaryContext(out: Tok[]): boolean {
  const last = out[out.length - 1];
  if (!last) return true;
  return last.t === "op" && last.v !== ")" && last.v !== "]";
}

type Node =
  | { k: "lit"; v: unknown }
  | { k: "path"; root: string; segs: Array<string | Node> }
  | { k: "not"; e: Node }
  | { k: "bin"; op: string; l: Node; r: Node }
  | { k: "call"; fn: string; args: Node[] };

const WORD_OPERATORS = new Set(["contains", "matches", "startsWith", "endsWith", "in"]);
const FUNCTIONS = new Set([
  "exists",
  "isEmpty",
  "len",
  "lower",
  "upper",
  "trim",
  "number",
  "string",
  "now",
]);

class Parser {
  private pos = 0;
  private depth = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(): Tok {
    return this.toks[this.pos];
  }
  private next(): Tok {
    return this.toks[this.pos++];
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t.t === "op" && t.v === v;
  }
  private isWord(v: string): boolean {
    const t = this.peek();
    return t.t === "id" && t.v === v;
  }
  private expectOp(v: string): void {
    const t = this.next();
    if (t.t !== "op" || t.v !== v) throw new ExpressionError(`expected "${v}"`);
  }

  parse(): Node {
    const n = this.or();
    if (this.peek().t !== "eof") throw new ExpressionError("unexpected trailing input");
    return n;
  }

  private guard<T>(fn: () => T): T {
    if (++this.depth > MAX_DEPTH) throw new ExpressionError("expression nested too deeply");
    try {
      return fn();
    } finally {
      this.depth--;
    }
  }

  private or(): Node {
    let l = this.and();
    while (this.isOp("||") || this.isWord("or")) {
      this.next();
      l = { k: "bin", op: "||", l, r: this.and() };
    }
    return l;
  }
  private and(): Node {
    let l = this.not();
    while (this.isOp("&&") || this.isWord("and")) {
      this.next();
      l = { k: "bin", op: "&&", l, r: this.not() };
    }
    return l;
  }
  private not(): Node {
    return this.guard(() => {
      if (this.isOp("!") || this.isWord("not")) {
        this.next();
        return { k: "not", e: this.not() };
      }
      return this.cmp();
    });
  }
  private cmp(): Node {
    const l = this.primary();
    const t = this.peek();
    if (t.t === "op" && ["==", "!=", "===", "!==", ">", ">=", "<", "<="].includes(t.v)) {
      this.next();
      const op = t.v === "===" ? "==" : t.v === "!==" ? "!=" : t.v;
      return { k: "bin", op, l, r: this.primary() };
    }
    if (t.t === "id" && WORD_OPERATORS.has(t.v)) {
      this.next();
      return { k: "bin", op: t.v, l, r: this.primary() };
    }
    return l;
  }
  private primary(): Node {
    return this.guard(() => {
      const t = this.next();
      if (t.t === "num" || t.t === "str") return { k: "lit", v: t.v };
      if (t.t === "op" && t.v === "(") {
        const e = this.or();
        this.expectOp(")");
        return e;
      }
      if (t.t === "id") {
        if (t.v === "true") return { k: "lit", v: true };
        if (t.v === "false") return { k: "lit", v: false };
        if (t.v === "null") return { k: "lit", v: null };
        if (this.isOp("(")) {
          if (!FUNCTIONS.has(t.v)) throw new ExpressionError(`unknown function "${t.v}"`);
          this.next();
          const args: Node[] = [];
          if (!this.isOp(")")) {
            args.push(this.or());
            while (this.isOp(",")) {
              this.next();
              args.push(this.or());
            }
          }
          this.expectOp(")");
          return { k: "call", fn: t.v, args };
        }
        if (FORBIDDEN_KEYS.has(t.v)) throw new ExpressionError(`forbidden identifier "${t.v}"`);
        const segs: Array<string | Node> = [];
        for (;;) {
          if (this.isOp(".")) {
            this.next();
            const id = this.next();
            if (id.t !== "id") throw new ExpressionError("expected property name after '.'");
            if (FORBIDDEN_KEYS.has(id.v))
              throw new ExpressionError(`forbidden identifier "${id.v}"`);
            segs.push(id.v);
            continue;
          }
          if (this.isOp("[")) {
            this.next();
            const idx = this.next();
            if (idx.t === "num") segs.push(String(idx.v));
            else if (idx.t === "str") {
              if (FORBIDDEN_KEYS.has(idx.v)) throw new ExpressionError(`forbidden key "${idx.v}"`);
              segs.push(idx.v);
            } else throw new ExpressionError("only literal indexes are allowed");
            this.expectOp("]");
            continue;
          }
          break;
        }
        if (this.isOp("(")) throw new ExpressionError("method calls are not allowed");
        return { k: "path", root: t.v, segs };
      }
      throw new ExpressionError("unexpected token");
    });
  }
}

/** Parse (and thereby validate) an expression. Throws ExpressionError on anything unsafe. */
export function compileExpression(src: string): Node {
  if (typeof src !== "string") throw new ExpressionError("expression must be a string");
  if (src.length > MAX_EXPRESSION_LENGTH) throw new ExpressionError("expression too long");
  return new Parser(tokenize(src)).parse();
}

function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return Boolean(v);
}

function evalNode(n: Node, scope: unknown): unknown {
  switch (n.k) {
    case "lit":
      return n.v;
    case "path": {
      const segs = [
        n.root,
        ...n.segs.map((s) => (typeof s === "string" ? s : String(evalNode(s, scope)))),
      ];
      return getPath(scope, segs);
    }
    case "not":
      return !truthy(evalNode(n.e, scope));
    case "call": {
      const a = n.args.map((x) => evalNode(x, scope));
      switch (n.fn) {
        case "exists":
          return a[0] !== undefined;
        case "isEmpty":
          return isEmptyValue(a[0]);
        case "len":
          return Array.isArray(a[0]) || typeof a[0] === "string"
            ? (a[0] as string | unknown[]).length
            : a[0] && typeof a[0] === "object"
              ? Object.keys(a[0] as object).length
              : 0;
        case "lower":
          return toText(a[0]).toLowerCase();
        case "upper":
          return toText(a[0]).toUpperCase();
        case "trim":
          return toText(a[0]).trim();
        case "number":
          return toNumber(a[0]);
        case "string":
          return toText(a[0]);
        case "now":
          return Date.now();
        default:
          throw new ExpressionError(`unknown function "${n.fn}"`);
      }
    }
    case "bin": {
      if (n.op === "&&") return truthy(evalNode(n.l, scope)) && truthy(evalNode(n.r, scope));
      if (n.op === "||") return truthy(evalNode(n.l, scope)) || truthy(evalNode(n.r, scope));
      const l = evalNode(n.l, scope);
      const r = evalNode(n.r, scope);
      switch (n.op) {
        case "==":
          return looseEquals(l, r, false);
        case "!=":
          return !looseEquals(l, r, false);
        case ">":
          return compareNumbers(l, r, (x, y) => x > y);
        case ">=":
          return compareNumbers(l, r, (x, y) => x >= y);
        case "<":
          return compareNumbers(l, r, (x, y) => x < y);
        case "<=":
          return compareNumbers(l, r, (x, y) => x <= y);
        case "contains":
          return containsValue(l, r, false);
        case "startsWith":
          return toText(l).startsWith(toText(r));
        case "endsWith":
          return toText(l).endsWith(toText(r));
        case "in":
          return containsValue(r, l, false);
        case "matches":
          return safeRegexTest(toText(r), l);
        default:
          throw new ExpressionError(`unknown operator ${n.op}`);
      }
    }
  }
}

/** Evaluate a safe expression against a payload. Throws ExpressionError when invalid. */
export function evaluateExpression(src: string, payload: unknown): boolean {
  const ast = compileExpression(src);
  return truthy(evalNode(ast, payload));
}

/** Validate an expression without evaluating; returns an error message or null. */
export function validateExpression(src: string): string | null {
  try {
    compileExpression(src);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export interface FilterResult {
  pass: boolean;
  reason?: string;
}

/** Evaluate a trigger filter (conditions AND expression). */
export function evaluateFilter(filter: TriggerFilter | undefined, payload: unknown): FilterResult {
  if (!filter) return { pass: true };
  if (filter.conditions && !evaluateGroup(filter.conditions, payload)) {
    return { pass: false, reason: "conditions not met" };
  }
  const expr = filter.expression?.trim();
  if (expr) {
    try {
      if (!evaluateExpression(expr, payload)) return { pass: false, reason: "expression is false" };
    } catch (e) {
      return {
        pass: false,
        reason: `expression error: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  }
  return { pass: true };
}
