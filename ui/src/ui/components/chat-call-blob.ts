/**
 * <chat-call-blob> — the moving voice blob inside a chat while THIS chat's
 * voice call is live (<chat-call-button> starts calls with stay:true, so the
 * user never leaves the chat).
 *
 * Same drive as the voice terminal (session-view.ts): every animation frame it
 * samples voiceCall.levels(), runs the terminal's blobDrive mapping and calls
 * voiceBlob.update(dominant, t, bass, treble, user, agent). The state follows
 * chatBlobPhase(): listening (user dominates), speaking (agent dominates),
 * processing (call up, both silent), idle (no call).
 *
 * Mounted when the call connects, disposed when it ends or the chat unmounts —
 * one canvas at most per element. Calls for other sessions and secure sessions
 * never show it.
 */

import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { VoiceBlob } from "./voice-blob";
import { chatBlobPhase, chatBlobVisible } from "./chat-call-blob-state";
import { VOICE_CALL_STATE_EVENT, voiceCall } from "../views/voice-robovoice/call-store.js";
import type { CallBinding } from "../views/voice-robovoice/call-target.js";
import type { RoomLevels } from "../views/voice-robovoice/call-types.js";
import { blobDrive } from "../views/voice-robovoice/live-state.js";

/**
 * Test hook (visual verification without a live mic): force a call binding
 * and/or a levels source. `window.__ibChatCallBlobTest({ call, levels })`;
 * pass null to clear. Inert unless called.
 */
type TestOverride = { call?: CallBinding | null; levels?: (() => RoomLevels) | null } | null;
let testOverride: TestOverride = null;
const instances = new Set<ChatCallBlob>();
if (typeof window !== "undefined") {
  (window as unknown as { __ibChatCallBlobTest?: (o: TestOverride) => void }).__ibChatCallBlobTest = (o) => {
    testOverride = o;
    for (const el of instances) el.refreshCall();
  };
}

@customElement("chat-call-blob")
export class ChatCallBlob extends LitElement {
  @property() sessionKey = "";
  @state() private call: CallBinding | null = null;

  private blob: VoiceBlob | null = null;
  private raf: number | null = null;
  /** Last frame's mapped phase + dominant level (data-* for inspection). */
  private lastPhase = "idle";

  static styles = css`
    :host {
      display: block;
    }
    .wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      padding: 6px 0 2px;
      pointer-events: none;
    }
    .host {
      position: relative;
      width: 200px;
      height: 200px;
    }
    @media (max-height: 640px) {
      .host {
        width: 160px;
        height: 160px;
      }
    }
    .host canvas {
      display: block;
      width: 100% !important;
      height: 100% !important;
    }
    .label {
      font-size: 10.5px;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      font-family: ui-monospace, "JetBrains Mono", monospace;
      color: var(--g-primary, #fbbf24);
      opacity: 0.85;
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    instances.add(this);
    window.addEventListener(VOICE_CALL_STATE_EVENT, this.onCall);
    this.refreshCall();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    instances.delete(this);
    window.removeEventListener(VOICE_CALL_STATE_EVENT, this.onCall);
    this.disposeBlob();
  }

  /** Re-read the tab's call binding (store or test hook). */
  refreshCall(): void {
    if (testOverride && "call" in testOverride) {
      this.call = testOverride.call ?? null;
      return;
    }
    const s = voiceCall.state;
    this.call = { phase: s.phase, agentId: s.agentId, sessionKey: s.sessionKey, error: s.error };
  }

  private onCall = (e: Event) => {
    if (testOverride && "call" in testOverride) return;
    this.call = (e as CustomEvent<CallBinding>).detail ?? null;
  };

  private get visible(): boolean {
    return chatBlobVisible(this.sessionKey, this.call);
  }

  private levels(): RoomLevels {
    return testOverride?.levels ? testOverride.levels() : voiceCall.levels();
  }

  protected willUpdate(): void {
    // Keep the newest message in view when the blob's space opens up.
    if (this.visible && !this.blob) this.pinThread = this.threadAtBottom();
  }

  private pinThread = false;

  private thread(): HTMLElement | null {
    let node: HTMLElement | null = this.parentElement;
    while (node) {
      const t = node.querySelector?.(".chat-thread, .wc-scroll") as HTMLElement | null;
      if (t) return t;
      node = node.parentElement;
    }
    return null;
  }

  private threadAtBottom(): boolean {
    const t = this.thread();
    return !t || t.scrollHeight - t.scrollTop - t.clientHeight < 48;
  }

  protected updated(): void {
    if (this.visible) {
      this.mountBlob();
      if (this.pinThread) {
        this.pinThread = false;
        const t = this.thread();
        if (t) t.scrollTop = t.scrollHeight;
      }
    } else {
      this.disposeBlob();
    }
  }

  private mountBlob(): void {
    if (this.blob) return;
    const host = this.renderRoot.querySelector(".host") as HTMLElement | null;
    if (!host) return;
    try {
      this.blob = new VoiceBlob(host, { style: "audio-wireframe" });
    } catch (e) {
      console.warn("chat-call-blob: VoiceBlob mount failed", e);
      this.blob = null;
      return;
    }
    const tick = (t: number) => {
      if (!this.blob) return;
      const f = this.levels();
      const s = voiceCall.state;
      const d = blobDrive({
        connected: true,
        muted: false,
        agentState: s.agentState ?? null,
        mic: f.mic,
        agentLevel: f.agentLevel,
        userSpeaking: f.userSpeaking,
        agentSpeaking: f.agentSpeaking,
      });
      const phase = chatBlobPhase(true, d);
      this.blob.setState(phase);
      this.blob.update(d.dominant, t, d.bass, d.treble, d.user, d.agent);
      if (phase !== this.lastPhase) {
        this.lastPhase = phase;
        this.dataset.phase = phase;
        this.requestUpdate();
      }
      this.dataset.level = d.dominant.toFixed(2);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private disposeBlob(): void {
    if (this.raf != null) cancelAnimationFrame(this.raf);
    this.raf = null;
    if (this.blob) {
      try {
        this.blob.dispose();
      } catch {
        /* ignore */
      }
    }
    this.blob = null;
    this.lastPhase = "idle";
    delete this.dataset.phase;
    delete this.dataset.level;
  }

  render() {
    if (!this.visible) return nothing;
    const label =
      this.lastPhase === "listening" ? "Listening" : this.lastPhase === "speaking" ? "Speaking" : this.lastPhase === "processing" ? "On call" : "Connecting";
    return html`<div class="wrap" data-testid="chat-call-blob">
      <div class="host" aria-hidden="true"></div>
      <span class="label" role="status">${label}</span>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-call-blob": ChatCallBlob;
  }
}
