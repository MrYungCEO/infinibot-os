import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../gateway";
import { awaitGatewayClient, getGatewayClient } from "../gateway-client.js";
import { icons } from "../icons";

/**
 * Setup › Backups (/setup → "Backups").
 *
 * InfiniBot takes a verified snapshot of your data before every update
 * (desktop auto-update, `infinibot update`, plugin updates, gateway self-update).
 * This panel lists those snapshots, makes one on demand and puts the previous
 * one back in one click. Backed by backup.update.* (src/gateway/server-methods/update-backups.ts).
 */

export interface BackupRow {
  id: string;
  createdAt: string;
  reason: string;
  appVersion: string | null;
  targetVersion: string | null;
  fileCount: number;
  totalBytes: number;
  archive: { bytes: number };
}
interface BackupList {
  root: string;
  keep: number;
  busy: boolean;
  backups: BackupRow[];
}

const REASON_LABEL: Record<string, string> = {
  "desktop-update": "Before desktop update",
  "cli-update": "Before InfiniBot update",
  "gateway-update": "Before InfiniBot update",
  "plugin-update": "Before plugin update",
  "pre-restore": "Before a restore",
  manual: "Made by you",
};

export function backupReasonLabel(reason: string): string {
  return REASON_LABEL[reason] ?? reason.replace(/-/g, " ");
}

export function formatBackupSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

/** The backup "Restore previous backup" puts back: newest one that isn't a pre-restore safety copy. */
export function previousBackup(rows: BackupRow[]): BackupRow | null {
  return rows.find((r) => r.reason !== "pre-restore") ?? rows[0] ?? null;
}

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

@customElement("backups-settings")
export class BackupsSettings extends LitElement {
  @state() private list: BackupList | null = null;
  @state() private error: string | null = null;
  @state() private notice: string | null = null;
  @state() private busy: "create" | "restore" | null = null;
  @state() private confirmId: string | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async client(): Promise<GatewayBrowserClient | null> {
    return getGatewayClient() ?? (await awaitGatewayClient(15_000).catch(() => null));
  }

  private async load(): Promise<void> {
    const c = await this.client();
    if (!c) return void (this.error = "Not connected to InfiniBot");
    try {
      this.list = (await c.request("backup.update.list", {})) as BackupList;
      this.error = null;
    } catch (e) {
      this.error = String((e as Error).message ?? e);
    }
  }

  private async create(): Promise<void> {
    const c = await this.client();
    if (!c) return;
    this.busy = "create";
    this.notice = null;
    try {
      await c.request("backup.update.create", {});
      this.notice = "Backup made and verified.";
      this.error = null;
    } catch (e) {
      this.error = String((e as Error).message ?? e);
    } finally {
      this.busy = null;
      await this.load();
    }
  }

  private async restore(id: string): Promise<void> {
    const c = await this.client();
    if (!c) return;
    this.busy = "restore";
    this.confirmId = null;
    this.notice = null;
    try {
      const res = (await c.request("backup.update.restore", { id })) as {
        restoredFiles: number;
        safetyBackupId: string | null;
      };
      this.notice = `Restored ${res.restoredFiles.toLocaleString()} files. Your data from just before the restore was saved too, so this can be undone. Restart InfiniBot to load the restored data.`;
      this.error = null;
    } catch (e) {
      this.error = String((e as Error).message ?? e);
    } finally {
      this.busy = null;
      await this.load();
    }
  }

  private renderConfirm(row: BackupRow) {
    return html`
      <div class="confirm" role="alertdialog" aria-label="Confirm restore">
        <p>
          Put back your data from <strong>${when(row.createdAt)}</strong>${row.appVersion ? html` (version ${row.appVersion})` : nothing}?
          Your current data is backed up first, so you can undo this.
        </p>
        <div class="row">
          <button class="primary" data-testid="backup-restore-confirm" ?disabled=${this.busy !== null} @click=${() => void this.restore(row.id)}>
            ${icons.clockRotate} Yes, restore
          </button>
          <button class="ghost" @click=${() => (this.confirmId = null)}>Cancel</button>
        </div>
      </div>
    `;
  }

  render() {
    const list = this.list;
    if (!list) return html`<p class="muted">${this.error ?? "Loading backups…"}</p>`;
    const prev = previousBackup(list.backups);
    return html`
      <section class="card">
        <header>
          <span class="badge">${icons.shieldCheck}</span>
          <div>
            <h3>Backups</h3>
            <p class="muted">
              InfiniBot makes a verified backup of your settings, chats, memory, reports and plugin data before every update.
              If the backup fails, the update doesn't run. The last ${list.keep} backups are kept.
            </p>
          </div>
        </header>

        <div class="hero">
          <div class="hero-text">
            <span class="eyebrow">Previous backup</span>
            ${prev
              ? html`<strong>${when(prev.createdAt)}</strong>
                  <span class="muted small">${backupReasonLabel(prev.reason)}${prev.appVersion ? ` · v${prev.appVersion}` : ""} · ${prev.fileCount.toLocaleString()} files · ${formatBackupSize(prev.archive.bytes)}</span>`
              : html`<strong>No backups yet</strong><span class="muted small">One is made automatically before the next update.</span>`}
          </div>
          <div class="row">
            <button class="primary" data-testid="backup-restore-previous" ?disabled=${!prev || this.busy !== null} @click=${() => prev && (this.confirmId = prev.id)}>
              ${icons.clockRotate} ${this.busy === "restore" ? "Restoring…" : "Restore previous backup"}
            </button>
            <button class="ghost" data-testid="backup-create" ?disabled=${this.busy !== null} @click=${() => void this.create()}>
              ${icons.download} ${this.busy === "create" ? "Backing up…" : "Back up now"}
            </button>
          </div>
        </div>
        ${prev && this.confirmId === prev.id ? this.renderConfirm(prev) : nothing}
        ${this.notice ? html`<p class="ok" role="status">${this.notice}</p>` : nothing}
        ${this.error ? html`<p class="warn" role="alert">${this.error}</p>` : nothing}

        ${list.backups.length
          ? html`
              <h4>All backups</h4>
              <ul class="list">
                ${list.backups.map(
                  (b) => html`
                    <li>
                      <span class="icon">${icons.clock}</span>
                      <div class="meta">
                        <strong>${when(b.createdAt)}</strong>
                        <span class="muted small">${backupReasonLabel(b.reason)}${b.appVersion ? ` · v${b.appVersion}` : ""}${b.targetVersion ? ` → v${b.targetVersion}` : ""} · ${b.fileCount.toLocaleString()} files · ${formatBackupSize(b.archive.bytes)}</span>
                      </div>
                      <button class="ghost small-btn" ?disabled=${this.busy !== null} @click=${() => (this.confirmId = b.id)}>Restore</button>
                    </li>
                    ${this.confirmId === b.id && b.id !== prev?.id ? html`<li class="nested">${this.renderConfirm(b)}</li>` : nothing}
                  `,
                )}
              </ul>
            `
          : nothing}
        <p class="muted small">Stored in <code>${list.root}</code>. From a terminal: <code>infinibot backup list</code>, <code>infinibot backup restore</code>.</p>
      </section>
    `;
  }

  static styles = css`
    :host { display: block; max-width: 760px; }
    .card { display: grid; gap: 14px; padding: 20px; border-radius: 18px; border: 1px solid color-mix(in srgb, var(--g-primary, #d9b657) 30%, transparent); background: linear-gradient(160deg, color-mix(in srgb, var(--g-primary, #d9b657) 7%, transparent), rgba(0, 0, 0, 0.18)); }
    header { display: flex; gap: 14px; align-items: flex-start; }
    .badge { display: grid; place-items: center; width: 40px; height: 40px; flex: none; border-radius: 12px; color: var(--g-primary, #d9b657); background: color-mix(in srgb, var(--g-primary, #d9b657) 14%, transparent); }
    .badge svg { width: 20px; height: 20px; }
    h3 { margin: 0 0 4px; font-size: 1.05rem; }
    h4 { margin: 6px 0 0; font-size: 0.75rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--g-primary, #d9b657); }
    .muted { color: var(--muted, #a8a29e); margin: 0; font-size: 0.9rem; line-height: 1.45; }
    .small { font-size: 0.8rem; }
    .eyebrow { font-size: 0.7rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--g-primary, #d9b657); }
    .hero { display: flex; gap: 16px; align-items: center; justify-content: space-between; flex-wrap: wrap; padding: 14px 16px; border-radius: 14px; background: rgba(0, 0, 0, 0.22); border: 1px solid color-mix(in srgb, var(--g-primary, #d9b657) 22%, transparent); }
    .hero-text { display: grid; gap: 3px; min-width: 0; }
    .row { display: flex; gap: 10px; flex-wrap: wrap; }
    button { font: inherit; font-weight: 600; display: inline-flex; gap: 8px; align-items: center; padding: 9px 16px; border-radius: 999px; border: 0; cursor: pointer; min-height: 40px; }
    button.primary { background: linear-gradient(135deg, #f0d58a, var(--g-primary, #d9b657)); color: #0a0908; box-shadow: 0 6px 18px color-mix(in srgb, var(--g-primary, #d9b657) 25%, transparent); }
    button.ghost { background: transparent; color: inherit; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--g-primary, #d9b657) 45%, transparent); }
    button.small-btn { padding: 6px 14px; min-height: 34px; font-size: 0.85rem; }
    button[disabled] { opacity: 0.45; cursor: default; }
    .confirm { display: grid; gap: 10px; padding: 14px 16px; border-radius: 14px; border: 1px solid color-mix(in srgb, var(--g-primary, #d9b657) 50%, transparent); background: color-mix(in srgb, var(--g-primary, #d9b657) 9%, transparent); }
    .confirm p { margin: 0; line-height: 1.45; }
    .ok { color: var(--g-primary, #d9b657); font-weight: 600; margin: 0; }
    .warn { color: #f3b4a4; margin: 0; }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    .list li { display: flex; gap: 12px; align-items: center; padding: 10px 12px; border-radius: 12px; background: rgba(255, 255, 255, 0.025); border: 1px solid rgba(255, 255, 255, 0.06); }
    .list li.nested { display: block; padding: 0; border: 0; background: none; }
    .icon { color: var(--g-primary, #d9b657); display: grid; }
    .meta { display: grid; gap: 2px; flex: 1; min-width: 0; }
    .meta .small { overflow-wrap: anywhere; }
    code { font-size: 0.8rem; overflow-wrap: anywhere; }
    @media (max-width: 560px) { .hero .row, .hero .row button { width: 100%; justify-content: center; } }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "backups-settings": BackupsSettings;
  }
}
