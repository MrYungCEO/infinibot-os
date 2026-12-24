import { html, type TemplateResult } from "lit";
/** Workspace storage packs are a hosted feature: a self-hosted install uses this computer's own disk. */
export function renderStorage(..._a: unknown[]): TemplateResult {
  return html`<div class="card" style="max-width:640px;margin:32px auto;padding:24px">
    <h2 style="margin:0 0 8px">Storage</h2>
    <p>This install keeps its data on this computer, so there is no storage limit or add-on to manage.</p>
  </div>`;
}
