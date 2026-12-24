// Quick-reply buttons for KinglyVault's AI Chat, matching what InfiniBot's own
// chat renders (ui/src/ui/chat/rich-refs.ts: findChoicesFence +
// parseChoicesBody + trailingNumberedChoices). Kept in sync by
// chat-choices.test.mjs, which runs the same cases as rich-refs.test.ts.
//
//   ```choices fence   → buttons; the fence is removed from the shown text
//   trailing "1. … 2. …" list after a question → buttons; the text is kept

const FENCE_RE = /(^|\n)[ \t]{0,3}(`{3,}|~{3,})([^\n]*)\n[\s\S]*?(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g;
const CHOICES_INFO = /^\s*(choices|options|quick-?replies)\s*$/i;
const OPTION_LINE = /^\s*(?:[-*+•]|\d{1,2}[.)]|\[\s?\])\s+(.+?)\s*$/;

function cleanOption(s) {
  return s.replace(/^\*\*(.+)\*\*$/, '$1').replace(/^`(.+)`$/, '$1').trim();
}

function normType(v, multi) {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (s === 'multi' || s === 'multiple' || s === 'checkbox' || multi) return 'multi';
  if (s === 'confirm' || s === 'yesno' || s === 'yes/no' || s === 'boolean') return 'confirm';
  if (s === 'text' || s === 'input' || s === 'free') return 'text';
  return 'single';
}

function finish(c) {
  const options = Array.from(new Set(c.options.map((o) => o.slice(0, 120)))).slice(0, 12);
  if (c.type === 'confirm') return { ...c, options: options.length >= 2 ? options.slice(0, 2) : ['Yes', 'No'] };
  if (c.type === 'text') return { ...c, options };
  if (options.length === 0) return null;
  return { ...c, options };
}

/** Body of a ```choices fence → { prompt, type, options, placeholder } or null. */
export function parseChoicesBody(body) {
  const raw = String(body || '').trim();
  if (!raw) return null;
  if (raw.startsWith('{')) {
    try {
      const j = JSON.parse(raw);
      const type = normType(j.type, j.multi === true);
      const options = Array.isArray(j.options)
        ? j.options
            .map((o) => (typeof o === 'string' ? o : o && typeof o === 'object' ? String(o.label ?? o.value ?? '') : ''))
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const prompt = typeof j.question === 'string' ? j.question : typeof j.prompt === 'string' ? j.prompt : null;
      return finish({ prompt, type, options, placeholder: typeof j.placeholder === 'string' ? j.placeholder : null });
    } catch {
      /* fall through to the line format */
    }
  }
  let prompt = null;
  let type = null;
  let placeholder = null;
  const options = [];
  const loose = [];
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const kv = /^(type|multi|question|prompt|placeholder)\s*:\s*(.*)$/i.exec(t);
    if (kv) {
      const k = kv[1].toLowerCase();
      const v = kv[2].trim();
      if (k === 'type') type = normType(v, false);
      else if (k === 'multi') type = /^(true|yes|1)$/i.test(v) ? 'multi' : type;
      else if (k === 'placeholder') placeholder = v;
      else prompt = v;
      continue;
    }
    if (t.startsWith('?')) {
      prompt = t.slice(1).trim();
      continue;
    }
    const o = OPTION_LINE.exec(t);
    if (o) options.push(cleanOption(o[1]));
    else loose.push(t);
  }
  if ((type === 'confirm' || type === 'text') && !prompt && loose.length) prompt = loose.join(' ');
  else if (options.length === 0 && loose.length) options.push(...loose.map(cleanOption));
  else if (!prompt && loose.length) prompt = loose.join(' ');
  return finish({ prompt, type: type ?? 'single', options, placeholder });
}

function findChoicesFence(text) {
  FENCE_RE.lastIndex = 0;
  let m;
  while ((m = FENCE_RE.exec(text))) {
    if (!CHOICES_INFO.test(m[3] ?? '')) continue;
    const start = m.index + (m[1]?.length ?? 0);
    const block = text.slice(start, m.index + m[0].length);
    const lines = block.split('\n');
    const closed = lines.length > 1 && /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.test(lines[lines.length - 1]);
    if (!closed) return null;
    return { start, end: m.index + m[0].length, body: lines.slice(1, -1).join('\n') };
  }
  return null;
}

/** Same-length copy with fenced blocks and inline code blanked (rich-refs.ts maskCode(text, true)). */
function maskCode(text) {
  FENCE_RE.lastIndex = 0;
  return text
    .replace(FENCE_RE, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1(?!`)/g, (m) => m.replace(/[^\n]/g, ' '));
}

function trailingNumberedChoices(text) {
  const masked = maskCode(text);
  const lines = text.replace(/\s+$/, '').split('\n');
  const mlines = masked.replace(/\s+$/, '').split('\n');
  const items = [];
  let i = lines.length - 1;
  for (; i >= 0; i--) {
    const ml = mlines[i] ?? '';
    if (!ml.trim()) {
      if (items.length) break;
      continue;
    }
    const m = /^\s*(\d{1,2})[.)]\s+(.+?)\s*$/.exec(ml);
    if (!m) break;
    items.unshift(cleanOption(lines[i].replace(/^\s*\d{1,2}[.)]\s+/, '')));
  }
  if (items.length < 2 || items.length > 6 || items.some((s) => s.length > 80)) return null;
  let j = i;
  while (j >= 0 && !(mlines[j] ?? '').trim()) j--;
  const lead = j >= 0 ? mlines[j] ?? '' : '';
  if (!/\?\s*(\*\*)?\s*:?\s*$/.test(lead) && !/\?[^?]*:\s*$/.test(lead)) return null;
  return {
    prompt: null,
    type: 'single',
    options: items.map((s) => s.replace(/\s+[—–-]\s+.*$/, '').replace(/\*\*/g, '')),
    placeholder: null,
    source: 'list',
  };
}

/**
 * An assistant message's text → { text, choices } where `text` has a
 * ```choices fence removed and `choices` is what InfiniBot shows as buttons
 * (null when there are none).
 */
export function extractChoices(text) {
  const src = String(text || '');
  const fence = findChoicesFence(src);
  if (fence) {
    const spec = parseChoicesBody(fence.body);
    const rest = `${src.slice(0, fence.start)}${src.slice(fence.end)}`.replace(/\n{3,}/g, '\n\n').trim();
    if (spec) return { text: rest, choices: { ...spec, source: 'block' } };
    return { text: rest, choices: null };
  }
  return { text: src, choices: trailingNumberedChoices(src) };
}
