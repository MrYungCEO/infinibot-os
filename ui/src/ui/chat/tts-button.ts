/**
 * TTS Button Component - Speak agent responses through this gateway's voice
 *
 * Features:
 * - Click to play / pause / resume (/api/voice/tts: a local engine or the
 *   user's own provider key, chosen in Setup › Voice)
 * - Right-click for the voice menu (where the voice is set, stop playback)
 * - Visual feedback during playback; the reason when speaking isn't possible
 */

import { html, type TemplateResult } from "lit";
import { icons } from "../icons";
import {
  speakText,
  stopTTS,
  pauseTTS,
  resumeTTS,
  getMessageState,
  isMessagePlaying,
  isMessagePaused,
  onPlaybackChange,
  TtsUnavailableError,
} from "../controllers/tts";

const SPEAK_LABEL = "Speak aloud";
const PAUSE_LABEL = "Pause";
const RESUME_LABEL = "Resume";
const ERROR_LABEL = "Read-aloud failed";
const ERROR_FOR_MS = 4000;

const mountedButtons = new Set<HTMLButtonElement>();

onPlaybackChange(() => {
  mountedButtons.forEach(btn => updateButtonState(btn));
});

function updateButtonState(btn: HTMLButtonElement) {
  const messageId = btn.dataset.messageId || '';
  const state = getMessageState(messageId);
  const playing = state === 'playing';
  const paused = state === 'paused';

  btn.dataset.playing = playing ? '1' : '';
  btn.dataset.paused = paused ? '1' : '';
  if (btn.dataset.error === '1') return;
  const label = playing ? PAUSE_LABEL : paused ? RESUME_LABEL : SPEAK_LABEL;
  btn.title = label;
  btn.setAttribute('aria-label', label);

  const playIcon = btn.querySelector('.tts-btn__icon-play') as HTMLElement;
  const pauseIcon = btn.querySelector('.tts-btn__icon-pause') as HTMLElement;
  if (playIcon) playIcon.style.display = playing ? 'none' : 'inline';
  if (pauseIcon) pauseIcon.style.display = playing ? 'inline' : 'none';
}

function openVoiceSetup() {
  const app = document.querySelector("infinibot-app") as unknown as { setTab?: (t: string) => void } | null;
  app?.setTab?.("setup");
  window.dispatchEvent(new CustomEvent("infinibot:setup-section", { detail: { section: "voice" } }));
}

function placeMenu(menu: HTMLElement, event: MouseEvent) {
  menu.style.left = `${event.clientX}px`;
  menu.style.top = `${event.clientY}px`;
  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = `${window.innerWidth - rect.width - 10}px`;
  if (rect.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - rect.height - 10}px`;
}

function showContextMenu(event: MouseEvent, _text: string, messageId: string) {
  event.preventDefault();
  document.querySelector('.tts-context-menu')?.remove();

  const menu = document.createElement('div');
  menu.className = 'tts-context-menu';
  const stopRow = getMessageState(messageId) !== 'stopped'
    ? `<div class="tts-menu-divider"></div><button class="tts-menu-action tts-stop-btn">Stop playback</button>`
    : '';
  menu.innerHTML = `<div class="tts-menu-header"><span class="tts-menu-title">Voice</span></div>
    <div class="tts-menu-section"><div class="tts-menu-category">Replies are read with the voice set in Setup › Voice (on this machine or your own provider key).</div>
      <button class="tts-menu-action tts-setup-btn">Open Setup › Voice</button></div>${stopRow}`;
  document.body.appendChild(menu);
  placeMenu(menu, event);

  const close = () => {
    menu.remove();
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKeyDown);
  };
  const onDocClick = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) close(); };
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  setTimeout(() => document.addEventListener('click', onDocClick), 0);
  document.addEventListener('keydown', onKeyDown);

  menu.querySelector('.tts-setup-btn')?.addEventListener('click', () => { openVoiceSetup(); close(); });
  menu.querySelector('.tts-stop-btn')?.addEventListener('click', () => { stopTTS(messageId); close(); });
}

export function renderTTSButton(text: string, messageId: string): TemplateResult {
  return html`
    <button
      class="chat-tts-btn"
      type="button"
      title=${SPEAK_LABEL}
      aria-label=${SPEAK_LABEL}
      data-message-id=${messageId}
      @click=${async (e: Event) => {
        const btn = e.currentTarget as HTMLButtonElement;
        if (btn.dataset.loading === '1') return;

        if (isMessagePlaying(messageId)) {
          pauseTTS(messageId);
          return;
        }
        if (isMessagePaused(messageId)) {
          await resumeTTS(messageId);
          return;
        }

        btn.dataset.loading = '1';
        btn.disabled = true;

        try {
          await speakText(text, messageId);
        } catch (err) {
          console.error('[TTS] Error:', err);
          btn.dataset.error = '1';
          btn.title = err instanceof TtsUnavailableError ? err.message : ERROR_LABEL;

          setTimeout(() => {
            if (!btn.isConnected) return;
            delete btn.dataset.error;
            updateButtonState(btn);
          }, ERROR_FOR_MS);
        } finally {
          delete btn.dataset.loading;
          btn.disabled = false;
        }
      }}
      @contextmenu=${(e: MouseEvent) => showContextMenu(e, text, messageId)}
      @connectedCallback=${(e: Event) => {
        const btn = e.target as HTMLButtonElement;
        mountedButtons.add(btn);
      }}
      @disconnectedCallback=${(e: Event) => {
        const btn = e.target as HTMLButtonElement;
        mountedButtons.delete(btn);
      }}
    >
      <span class="tts-btn__icon" aria-hidden="true">
        <span class="tts-btn__icon-play">${icons.volumeUp || '🔊'}</span>
        <span class="tts-btn__icon-pause" style="display:none">${icons.pause || '⏸'}</span>
      </span>
    </button>
  `;
}
