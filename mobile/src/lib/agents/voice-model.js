/**
 * voice-model — pure helpers behind the agent's Voice tab (voice.persona.*),
 * the native counterpart of ui/src/ui/views/voice-persona-panel.ts.
 */
export const REWRITE_OPTIONS = [
  { key: 'off', label: 'Off' },
  { key: 'filter', label: 'Fast filter' },
  { key: 'llm', label: 'AI rewrite' },
];
export const PACING = ['slow', 'steady', 'quick'];
export const SENTENCES = ['short', 'medium'];
export const STYLE_SLIDERS = [
  { key: 'casual', label: 'Tone', left: 'Formal', right: 'Casual' },
  { key: 'humor', label: 'Humor', left: 'Serious', right: 'Funny' },
  { key: 'chatty', label: 'Length', left: 'Brief', right: 'Chatty' },
  { key: 'slang', label: 'Slang', left: 'None', right: 'Heavy' },
];
export const MAX_PERSONAS = 16;
export const LIST_LIMIT = { rules: 12, catchphrases: 12, avoid: 12, vocabulary: 40 };

export const toLines = (list) => (list || []).join('\n');
export const fromLines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);

export function uniqueId(id, personas) {
  let out = id;
  for (let n = 2; personas.some((p) => p.id === out); n++) out = `${id}-${n}`;
  return out;
}

const PRESET_ONLY = ['blurb', 'sample', 'privateOnly', 'badge', 'examples'];

/** A preset as a saveable persona: library-only fields dropped, id made unique. */
export function personaFromPreset(preset, personas) {
  const p = JSON.parse(JSON.stringify(preset));
  for (const k of PRESET_ONLY) delete p[k];
  return { ...p, id: uniqueId(p.id, personas) };
}

export function isPrivatePersona(p, view, presets) {
  if (!p) return false;
  if (p.privateOnly) return true;
  if (view?.privatePersonaIds?.includes(p.id)) return true;
  return (presets || []).some((x) => x.privateOnly && (x.id === p.presetId || x.id === p.id));
}

export const setCall = (agentId, personas, activeId, extra = {}) => ({
  method: 'voice.persona.set',
  params: { agentId, personas, activePersonaId: activeId || undefined, ...extra },
});
export const optionCall = (agentId, extra) => ({ method: 'voice.persona.set', params: { agentId, ...extra } });
export const activateCall = (agentId, personaId) => ({ method: 'voice.persona.setActive', params: { agentId, personaId } });

/** What to fix before saving, or null. Mirrors the gateway's limits. */
export function personaProblem(p) {
  if (!String(p?.name || '').trim()) return 'Give this persona a name.';
  if (p.name.length > 60) return 'Keep the name under 60 characters.';
  if (String(p.card || '').length > 900) return 'Keep the character description under 900 characters.';
  for (const [k, max] of Object.entries(LIST_LIMIT)) {
    if ((p[k] || []).length > max) return `Keep ${k} to ${max} lines.`;
  }
  return null;
}

export function explainVoiceError(err) {
  const m = err instanceof Error ? err.message : String(err?.message || err);
  if (/unknown method|not found.*voice\.persona|method not/i.test(m)) {
    return "This gateway doesn't have voice personas yet. Update and restart InfiniBot, then open this tab again.";
  }
  return m;
}

/** Voice choices for an engine, always including the saved one. */
export function voiceChoices(view, engine, current) {
  const v = view?.voices;
  let list = [];
  if (engine === 'chatterbox') list = (v?.chatterbox?.voices || []).map((id) => ({ value: id, label: id }));
  else if (engine === 'kokoro') list = (v?.kokoro || []).map((k) => ({ value: k.id, label: k.name || k.id }));
  if (current && !list.some((x) => x.value === current)) list = [{ value: current, label: `${current} (saved)` }, ...list];
  return list;
}
