/** cdo.* method names (kept import-light for server-methods-list.ts). */

export const CDO_READ_METHODS = [
  "cdo.status",
  "cdo.requests.list",
  "cdo.requests.get",
  "cdo.monitors.list",
  "cdo.monitors.get",
  "cdo.incidents.list",
  "cdo.clients.list",
  "cdo.brief.get",
  "cdo.settings.get",
] as const;

export const CDO_WRITE_METHODS = [
  "cdo.requests.create",
  "cdo.requests.update",
  "cdo.requests.addCriterion",
  "cdo.requests.evidence",
  "cdo.requests.linkRun",
  "cdo.requests.block",
  "cdo.requests.unblock",
  "cdo.monitors.add",
  "cdo.monitors.update",
  "cdo.monitors.delete",
  "cdo.monitors.check",
  "cdo.incidents.note",
  "cdo.clients.upsert",
  "cdo.clients.delete",
  "cdo.brief.send",
  "cdo.watchdog.run",
  "cdo.settings.set",
] as const;
