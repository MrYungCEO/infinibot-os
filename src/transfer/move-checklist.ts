/**
 * The plain-language final checklist of a move/copy (wizard + agent tool):
 *   Agents ✓  Chats ✓  Telegram login ✓  Copier sources ✓  Broker logins ✓  Live trading off ✓
 * Built only from the target's own verification report (never from what the
 * sender hoped happened).
 */
import type { ImportReport } from "./import.js";

export type ChecklistItem = {
  id: "agents" | "chats" | "telegram" | "copier" | "brokers" | "live-off" | "settings" | "plugins";
  label: string;
  status: "ok" | "warn" | "fail" | "na";
  detail: string;
  /** One-click fix the UI / agent can run. */
  fix?: { action: "vault-repair" | "use-incoming" | "restart"; label: string };
};

export function moveChecklist(r: ImportReport): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  const comp = (id: string) => r.components.find((c) => c.id === id);
  const pending = r.restartRequired ? " (finishes when InfiniBot restarts)" : "";

  const agents = comp("agents");
  out.push({
    id: "agents",
    label: "Agents",
    status: !agents || agents.mode === "skip" ? "na" : agents.status === "fail" ? "fail" : "ok",
    detail:
      !agents || agents.mode === "skip"
        ? "not moved"
        : `${agents.expected} file(s) checked${pending}`,
  });
  const session = r.checks.find((c) => c.id === "session");
  out.push({
    id: "chats",
    label: "Chats",
    status: !agents || agents.mode === "skip" ? "na" : session?.status === "fail" ? "fail" : "ok",
    detail:
      session?.detail ?? (agents && agents.mode !== "skip" ? "chat history moved" : "not moved"),
  });
  const cfg = comp("config");
  out.push({
    id: "settings",
    label: "Settings & connections",
    status: !cfg || cfg.mode === "skip" ? "na" : cfg.status === "fail" ? "fail" : "ok",
    detail:
      r.warnings.find((w) => /reconnect needed/.test(w)) ??
      (cfg && cfg.mode !== "skip" ? "settings moved" : "not moved"),
  });

  const it = (r.vaults ?? []).filter((v) => v.pluginId === "infinitrade");
  const file = (name: string) => {
    for (const v of it) {
      const f = v.files.find((x) => x.name === name);
      if (f) return f;
    }
    return null;
  };
  const vaultFix = { action: "vault-repair" as const, label: "Fix logins" };
  const tg = file("telegram.enc");
  if (r.infinitrade.present || tg) {
    out.push({
      id: "telegram",
      label: "Telegram login",
      status: !tg
        ? "na"
        : !tg.readableAtSource
          ? "warn"
          : tg.readableOnTarget === false
            ? "fail"
            : "ok",
      detail: !tg
        ? "Telegram wasn't logged in on the old PC"
        : !tg.readableAtSource
          ? "the old PC's Telegram login was already unreadable — log in again here"
          : tg.readableOnTarget === false
            ? "the Telegram login can't be opened on this PC"
            : tg.readableOnTarget === null
              ? "moved — opens when InfiniBot restarts"
              : "moved — no new code needed",
      ...(tg?.readableAtSource && tg.readableOnTarget === false ? { fix: vaultFix } : {}),
    });
    const inBundle = r.infinitrade.sourcesInBundle ?? 0;
    const onTarget = r.infinitrade.sourcesOnTarget ?? 0;
    out.push({
      id: "copier",
      label: "Copier sources",
      status:
        inBundle === 0 ? "na" : onTarget >= inBundle ? "ok" : r.restartRequired ? "warn" : "fail",
      detail:
        inBundle === 0
          ? "no copier sources on the old PC"
          : `${onTarget} of ${inBundle} source(s) here${onTarget < inBundle && r.keptPluginData?.length ? " — this PC kept its own copier settings: use “Use the incoming version”" : pending}`,
      ...(inBundle > 0 && onTarget < inBundle && r.keptPluginData?.length
        ? { fix: { action: "use-incoming" as const, label: "Use the moved copier settings" } }
        : {}),
    });
    const brokers = [file("broker-logins.enc"), file("tradelocker.enc")].filter(
      (x): x is NonNullable<typeof x> => Boolean(x),
    );
    const broken = brokers.filter((b) => b.readableAtSource && b.readableOnTarget === false);
    out.push({
      id: "brokers",
      label: "Broker logins",
      status: !brokers.length
        ? "na"
        : broken.length
          ? "fail"
          : brokers.some((b) => !b.readableAtSource)
            ? "warn"
            : "ok",
      detail: !brokers.length
        ? "no broker logins on the old PC"
        : broken.length
          ? `${broken.map((b) => b.label).join(", ")} can't be opened on this PC`
          : `${brokers.map((b) => b.label).join(", ")} moved`,
      ...(broken.length ? { fix: vaultFix } : {}),
    });
    out.push({
      id: "live-off",
      label: "Live trading off",
      status: r.infinitrade.armedOnTarget > 0 ? "fail" : "ok",
      detail:
        r.infinitrade.armedOnTarget > 0
          ? `${r.infinitrade.armedOnTarget} LIVE setting(s) still armed`
          : `LIVE is off on this PC${r.infinitrade.disarmedFlags ? ` (${r.infinitrade.disarmedFlags} switched off)` : ""} — turn it on here when you're ready`,
    });
  }
  if (r.restartRequired)
    out.push({
      id: "plugins",
      label: "Restart",
      status: "warn",
      detail: `${r.pendingFiles?.length ?? 0} file(s) were in use and go in place when InfiniBot restarts`,
      fix: { action: "restart", label: "Restart InfiniBot" },
    });
  return out;
}

/** All good (ignoring "not applicable")? */
export function checklistOk(items: ChecklistItem[]): boolean {
  return items.every((i) => i.status === "ok" || i.status === "na");
}
