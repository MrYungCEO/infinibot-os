/**
 * highlight — a tiny, dependency-free syntax tokenizer for the file viewer.
 * Line-based (so long files virtualize per line), good enough for reading
 * code on a phone: comments, strings, numbers, keywords, punctuation.
 *
 *   tokenizeLine('const a = "x"; // hi', 'js')
 *   → [{t:'kw',v:'const'},{t:'tx',v:' a = '},{t:'str',v:'"x"'},{t:'tx',v:'; '},{t:'com',v:'// hi'}]
 *
 * Block comments carry across lines via the returned `state` ({ block }).
 */

const KW = {
  js: 'await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield async interface type enum implements private public protected readonly as',
  py: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self',
  sh: 'if then else elif fi for while do done case esac in function return export local echo exit set unset source',
  go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false',
  rs: 'as async await break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
  sql: 'select from where and or not insert into values update set delete create table index drop alter join left right inner outer on group by order having limit as null is in like distinct union',
  css: 'important media import from to keyframes',
  c: 'auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class public private protected virtual namespace template typename using bool true false nullptr',
};

const LANG_OF_EXT = {
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', vue: 'js', svelte: 'js', dart: 'js', java: 'c', kt: 'c', swift: 'c', cs: 'c', php: 'js',
  py: 'py', rb: 'py', lua: 'py',
  sh: 'sh', bash: 'sh', zsh: 'sh', dockerfile: 'sh', makefile: 'sh', env: 'sh', ini: 'sh', toml: 'sh', conf: 'sh', cfg: 'sh', yaml: 'sh', yml: 'sh',
  go: 'go', rs: 'rs', sql: 'sql', css: 'css', scss: 'css', less: 'css',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', hpp: 'c',
  json: 'json', jsonc: 'json', html: 'html', htm: 'html', xml: 'html', md: 'md', markdown: 'md',
};

const KW_SETS = Object.fromEntries(Object.entries(KW).map(([k, v]) => [k, new Set(v.split(' '))]));

export function langOf(ext) {
  return LANG_OF_EXT[String(ext || '').toLowerCase()] || null;
}

function lineComment(lang) {
  if (lang === 'py' || lang === 'sh') return '#';
  if (lang === 'sql') return '--';
  if (lang === 'json' || lang === 'html' || lang === 'md' || lang === 'css') return null;
  return '//';
}

function blockComment(lang) {
  if (lang === 'html' || lang === 'md') return ['<!--', '-->'];
  if (lang === 'py' || lang === 'sh' || lang === 'json') return null;
  return ['/*', '*/'];
}

const WORD = /[A-Za-z_$][\w$]*/y;
const NUM = /(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/y;

export function tokenizeLine(line, lang, state = {}) {
  const out = [];
  const push = (t, v) => {
    if (!v) return;
    const last = out[out.length - 1];
    if (last && last.t === t) last.v += v;
    else out.push({ t, v });
  };
  const s = String(line ?? '');
  if (!lang) return { tokens: [{ t: 'tx', v: s }], state: {} };
  const lc = lineComment(lang);
  const bc = blockComment(lang);
  const kw = KW_SETS[lang === 'json' ? 'js' : lang] || null;
  let i = 0;
  let block = !!state.block;
  while (i < s.length) {
    if (block && bc) {
      const end = s.indexOf(bc[1], i);
      if (end < 0) { push('com', s.slice(i)); i = s.length; break; }
      push('com', s.slice(i, end + bc[1].length));
      i = end + bc[1].length;
      block = false;
      continue;
    }
    if (bc && s.startsWith(bc[0], i)) { block = true; continue; }
    if (lc && s.startsWith(lc, i)) { push('com', s.slice(i)); break; }
    const ch = s[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < s.length && s[j] !== ch) j += s[j] === '\\' ? 2 : 1;
      const v = s.slice(i, Math.min(j + 1, s.length));
      // JSON keys read as keys, values as strings.
      push(lang === 'json' && /^\s*:/.test(s.slice(j + 1)) ? 'key' : 'str', v);
      i = j + 1;
      continue;
    }
    if (lang === 'html' && ch === '<') {
      const m = /<\/?[A-Za-z][\w:-]*/y;
      m.lastIndex = i;
      const r = m.exec(s);
      if (r) { push('kw', r[0]); i += r[0].length; continue; }
    }
    if (/\d/.test(ch) && !/[\w$]/.test(s[i - 1] || '')) {
      NUM.lastIndex = i;
      const r = NUM.exec(s);
      if (r) { push('num', r[0]); i += r[0].length; continue; }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      WORD.lastIndex = i;
      const r = WORD.exec(s);
      const w = r ? r[0] : ch;
      const isKw = kw && (kw.has(w) || (lang === 'sql' && kw.has(w.toLowerCase())));
      push(isKw ? 'kw' : /^[A-Z]/.test(w) && lang !== 'sql' ? 'type' : 'tx', w);
      i += w.length;
      continue;
    }
    if (lang === 'md' && i === 0 && /^#{1,6}\s/.test(s)) { push('kw', s); break; }
    push(/[{}()[\];,.:=<>+\-*/%!&|^~?]/.test(ch) ? 'pun' : 'tx', ch);
    i += 1;
  }
  return { tokens: out, state: { block } };
}

/** Tokenize a whole file → array of token lines (capped). */
export function tokenizeText(text, lang, maxLines = 5000) {
  const lines = String(text ?? '').split(/\r?\n/);
  const capped = lines.length > maxLines;
  const use = capped ? lines.slice(0, maxLines) : lines;
  let st = {};
  const out = use.map((ln) => {
    const r = tokenizeLine(ln, lang, st);
    st = r.state;
    return r.tokens;
  });
  return { lines: out, total: lines.length, capped };
}
