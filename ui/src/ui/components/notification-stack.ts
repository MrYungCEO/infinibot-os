import { LitElement, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { NotificationsState } from "../controllers/notifications";
import { getActiveNotifications } from "../controllers/notifications";
import "./glass-notification";

@customElement("notification-stack")
export class NotificationStack extends LitElement {
  createRenderRoot() {
    return this;
  }

  @property({ type: Object }) notifState!: NotificationsState;

  /**
   * Publish the stack's height on <html> as --ib-toast-stack-h so the
   * proactive FYI toasts (a separate stack at the same corner) queue below it
   * instead of drawing on top of it (styles/shell-layers.css).
   */
  private ro: ResizeObserver | null = null;
  private publishHeight = (): void => {
    const el = this.querySelector(".gn-stack") as HTMLElement | null;
    const h = el ? el.offsetHeight : 0;
    const root = document.documentElement;
    if (h > 0) root.style.setProperty("--ib-toast-stack-h", `${h + 10}px`);
    else root.style.removeProperty("--ib-toast-stack-h");
  };

  updated(): void {
    const el = this.querySelector(".gn-stack");
    this.ro?.disconnect();
    if (el && typeof ResizeObserver === "function") {
      this.ro = new ResizeObserver(this.publishHeight);
      this.ro.observe(el);
    }
    this.publishHeight();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ro?.disconnect();
    this.ro = null;
    document.documentElement.style.removeProperty("--ib-toast-stack-h");
  }

  render() {
    if (!this.notifState) return nothing;
    const active = getActiveNotifications(this.notifState);
    if (active.length === 0) return nothing;

    return html`
      <div class="gn-stack">
        ${active.map(
          (n) => html`
            <glass-notification
              .notification=${n}
              .notifState=${this.notifState}
            ></glass-notification>
          `,
        )}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "notification-stack": NotificationStack;
  }
}
