import { Type } from "@sinclair/typebox";
import { jsonResult, readStringParam, stringEnum } from "infinibot/plugin-sdk";
import type { AnyAgentTool } from "../../../src/agents/tools/common.js";

import { formatsOf } from "./rpc.js";
import type { SolidcraftService } from "./service.js";

const ACTIONS = ["status", "doctor", "install", "guide", "list", "create", "build", "inspect", "command", "version", "export", "attach", "open_viewer", "delete"] as const;

export function createSolidcraftTool(svc: SolidcraftService, readGuide: (name: string, file?: string) => Promise<string>): AnyAgentTool {
  return {
    label: "SolidCraft CAD",
    name: "solidcraft",
    description:
      "Agentic parametric 3D CAD with SolidCraft (open-source, Rust) over its MCP server, restricted to the designs folder. " +
      "Every build streams the model live to the 3D CAD page and the holographic HUD viewer. " +
      "Before the first build call action guide (solidcraft-modeling + reference.md) to learn command shapes. " +
      "Actions: status | doctor | install (official GitHub release, sha256-verified) | guide {name?, file?} | list {project_id?} | " +
      "create {name, project?, commands?} | build {id, commands:[{command, params}], atomic?, version?, note?} (steps run one by one and stream; atomic=true sends one all-or-nothing batch) | " +
      "inspect {id} (timeline + measure) | command {id, tool, args} (inspect_design, measure, body_topology, check_parameters, skill_reference, find_commands, describe_command, set_parameter, call_command, execute, batch, undo, redo) | " +
      "version {id, note?, formats?} (freeze design.sc + files + preview, attach to the linked project) | export {id, formats:[step|stl|3mf|obj|glb]} | " +
      "attach {id, project} (kanban project id or exact name) | open_viewer {id?, mode?: holo|page} | delete {id}. " +
      "Units mm, Z up. Verify each stage with measure against your own numbers.",
    parameters: Type.Object({
      action: stringEnum(ACTIONS),
      id: Type.Optional(Type.String({ description: "Design id or exact name." })),
      name: Type.Optional(Type.String()),
      description: Type.Optional(Type.String()),
      project: Type.Optional(Type.String({ description: "Kanban project id or exact name." })),
      project_id: Type.Optional(Type.String()),
      commands: Type.Optional(Type.Array(Type.Object({ command: Type.String(), params: Type.Optional(Type.Record(Type.String(), Type.Unknown())) }), { description: "SolidCraft command steps, e.g. {command:'solid.box', params:{length:40,width:30,height:10,center:[0,0,5]}}" })),
      atomic: Type.Optional(Type.Boolean()),
      version: Type.Optional(Type.Boolean({ description: "Freeze a version after a successful build." })),
      note: Type.Optional(Type.String()),
      tool: Type.Optional(Type.String()),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
      formats: Type.Optional(Type.Array(Type.String())),
      mode: Type.Optional(Type.String()),
      file: Type.Optional(Type.String()),
      tag: Type.Optional(Type.String({ description: "Release tag for install (default latest)." })),
    }),
    execute: async (_callId, raw) => {
      const p = raw as Record<string, unknown>;
      const action = readStringParam(p, "action", { required: true });
      const id = () => readStringParam(p, "id", { required: true });
      switch (action) {
        case "status":
          return jsonResult(await svc.status());
        case "doctor":
          return jsonResult(await svc.doctor());
        case "install":
          return jsonResult(await svc.install(readStringParam(p, "tag") || undefined));
        case "guide":
          return jsonResult({ guide: await readGuide(readStringParam(p, "name") || "solidcraft-modeling", readStringParam(p, "file") || undefined) });
        case "list": {
          const pid = readStringParam(p, "project_id");
          return jsonResult({ designs: svc.store.list().filter((d) => !pid || d.projectId === pid).map((d) => ({ id: d.id, name: d.name, project: d.projectName, versions: d.versions.length, steps: d.steps, state: d.state, measure: d.measure, lastError: d.lastError })) });
        }
        case "create": {
          const d = await svc.create({ name: readStringParam(p, "name") || "Untitled design", description: readStringParam(p, "description") || undefined, project: readStringParam(p, "project") || undefined, willBuild: !!p.commands });
          svc.openViewer(d.id, "holo");
          if (p.commands) return jsonResult({ design: d, build: await svc.build(d.id, p.commands, { atomic: p.atomic === true, version: p.version === true, note: readStringParam(p, "note") || undefined }) });
          return jsonResult({ design: d, next: "build {id, commands}" });
        }
        case "build":
          return jsonResult(await svc.build(id(), p.commands, { atomic: p.atomic === true, version: p.version === true, note: readStringParam(p, "note") || undefined }));
        case "inspect":
          return jsonResult(await svc.inspect(id()));
        case "command":
          return jsonResult(await svc.command(id(), readStringParam(p, "tool", { required: true }), (p.args as Record<string, unknown>) ?? {}));
        case "version":
          return jsonResult(await svc.snapshot(id(), readStringParam(p, "note") || "", formatsOf(p.formats)));
        case "export":
          return jsonResult(await svc.snapshot(id(), readStringParam(p, "note") || "export", formatsOf(p.formats) ?? ["step"]));
        case "attach":
          return jsonResult(await svc.attach(id(), readStringParam(p, "project", { required: true })));
        case "open_viewer":
          return jsonResult(svc.openViewer(readStringParam(p, "id") || null, p.mode === "page" ? "page" : "holo"));
        case "delete":
          await svc.remove(id());
          return jsonResult({ deleted: true });
        default:
          throw new Error(`solidcraft: unknown action '${action}'`);
      }
    },
  };
}
