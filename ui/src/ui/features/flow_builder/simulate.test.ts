import { describe, expect, it } from "vitest";
import type { FlowGraph } from "../../../../../src/shared/flows/types.js";
import { AI_PREVIEW_TEXT, SKIPPED_TEXT, matchRule, parseCsv, previewRunSummary, renderTemplate, simulateFlow, toCsv } from "./simulate";

const CSV = "name,score,city\nAda,91,London\nBob,40,Paris\n\"Cy, Jr\",77,Rome\n";

function g(nodes: FlowGraph["nodes"], edges: Array<[string, string, string?]>): FlowGraph {
  return { schema: 1, nodes, edges: edges.map(([s, t, p], i) => ({ id: `e${i}`, source: s, target: t, sourcePort: p })) };
}
const n = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type: type as never, x: 0, y: 0, config });

describe("csv helpers", () => {
  it("parses quotes, escaped quotes and CRLF", () => {
    expect(parseCsv('a,b\r\n"x ""y""",2\r\n')).toEqual([["a", "b"], ['x "y"', "2"]]);
  });
  it("writes csv with escaping", () => {
    expect(toCsv([{ a: "1,2", b: 'q"' }])).toBe('a,b\n"1,2","q"""\n');
  });
  it("renders templates", () => {
    expect(renderTemplate("Hi {{item.name}} ({{ run.id }}) {{item.none}}", { item: { name: "Ada" }, run: { id: "r1" } })).toBe("Hi Ada (r1) ");
  });
  it("compares numbers numerically", () => {
    expect(matchRule("91", "gte", "80")).toBe(true);
    expect(matchRule("9", "gte", "80")).toBe(false);
    expect(matchRule("", "is_empty", undefined)).toBe(true);
    expect(matchRule("London", "contains", "lon")).toBe(true);
  });
});

describe("simulateFlow", () => {
  const base = [
    n("t", "trigger.manual", { testPayload: { who: "me" } }),
    n("f", "file.input", { source: "inline", inlineName: "leads.csv", inlineText: CSV }),
    n("p", "parse.csv", { delimiter: ",", header: true }),
    n("k", "transform.filter", { field: "score", op: "gte", value: "70" }),
    n("o", "output.file", { format: "csv", filename: "hot-leads" }),
  ];
  it("runs the template pipeline and produces a preview csv", () => {
    const res = simulateFlow(g(base, [["t", "f"], ["f", "p"], ["p", "k"], ["k", "o"]]));
    expect(res.status).toBe("completed");
    const by = Object.fromEntries(res.nodes.map((r) => [r.nodeId, r]));
    expect(by.p.itemsOut).toBe(3);
    expect(by.k.itemsOut).toBe(2);
    expect(res.outputs).toHaveLength(1);
    expect(res.outputs[0].name).toBe("hot-leads.csv");
    expect(res.outputs[0].text).toBe('name,score,city\nAda,91,London\n"Cy, Jr",77,Rome\n');
  });

  it("splits if/else into yes and no ports", () => {
    const res = simulateFlow(
      g(
        [...base.slice(0, 3), n("i", "logic.if", { field: "city", op: "equals", value: "Paris" }), n("y", "transform.limit", { count: 5 }), n("no", "transform.limit", { count: 5 })],
        [["t", "f"], ["f", "p"], ["p", "i"], ["i", "y", "true"], ["i", "no", "false"]],
      ),
    );
    const by = Object.fromEntries(res.nodes.map((r) => [r.nodeId, r]));
    expect(by.y.itemsIn).toBe(1);
    expect(by.no.itemsIn).toBe(2);
  });

  it("fills AI placeholders and skips outside-world steps", () => {
    const res = simulateFlow(
      g(
        [n("t", "trigger.manual", { testPayload: { name: "Ada" } }), n("a", "ai.prompt", { outputField: "msg" }), n("h", "http.request", { method: "POST", url: "https://x.test" }), n("o", "output.file", { format: "json", filename: "r" })],
        [["t", "a"], ["a", "h"], ["h", "o"]],
      ),
    );
    const by = Object.fromEntries(res.nodes.map((r) => [r.nodeId, r]));
    expect(by.h.status).toBe("skipped");
    expect(by.h.preview).toBe(SKIPPED_TEXT);
    expect(JSON.parse(res.outputs[0].text)).toEqual([{ name: "Ada", msg: AI_PREVIEW_TEXT }]);
  });

  it("set / sort / limit / aggregate", () => {
    const res = simulateFlow(
      g(
        [...base.slice(0, 3), n("s", "transform.set", { fields: { tag: "lead-{{item.name}}" }, keepOthers: true }), n("so", "transform.sort", { field: "score", dir: "desc" }), n("l", "transform.limit", { count: 2 }), n("ag", "transform.aggregate", { sumField: "score" }), n("o", "output.file", { format: "json" })],
        [["t", "f"], ["f", "p"], ["p", "s"], ["s", "so"], ["so", "l"], ["l", "ag"], ["ag", "o"]],
      ),
    );
    expect(JSON.parse(res.outputs[0].text)).toEqual([{ count: 2, total_score: 168 }]);
    const lim = res.nodes.find((r) => r.nodeId === "l")!;
    expect(lim.preview).toContain("lead-Ada");
  });

  it("reports parse errors and skips what comes after", () => {
    const res = simulateFlow(g([n("t", "trigger.manual"), n("p", "parse.csv"), n("o", "output.file")], [["t", "p"], ["p", "o"]]));
    expect(res.status).toBe("failed");
    expect(res.nodes.find((r) => r.nodeId === "p")!.status).toBe("error");
    expect(res.nodes.find((r) => r.nodeId === "o")!.status).toBe("skipped");
    expect(res.outputs).toHaveLength(0);
  });

  it("previews pdf output as markdown", () => {
    const res = simulateFlow(g([n("t", "trigger.manual", { testPayload: { a: 1 } }), n("o", "output.file", { format: "pdf", filename: "rep", title: "Report" })], [["t", "o"]]));
    expect(res.outputs[0].name).toBe("rep-preview.md");
    expect(res.outputs[0].text).toContain("# Report");
  });

  it("wraps into a run summary", () => {
    const res = simulateFlow(g(base, [["t", "f"], ["f", "p"], ["p", "k"], ["k", "o"]]));
    const run = previewRunSummary("f1", res, new Date(0));
    expect(run.status).toBe("completed");
    expect(run.outputs[0].downloadable).toBe(true);
    expect(run.detail?.nodes).toHaveLength(5);
  });
});
