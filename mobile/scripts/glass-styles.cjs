#!/usr/bin/env node
/**
 * glass-styles — moves page styles onto the live theme and the glass tokens.
 * Safe to run again: a page that already follows the rules is left alone.
 *
 *   node scripts/glass-styles.cjs src/screens/MyScreen.js …     (or no files: all pages)
 *
 * Use it on a new page, or after a merge: take the other branch's version of a
 * page, then run this on it.
 *
 *   · StyleSheet.create at file level -> themedStyles (follows theme changes)
 *   · hard-coded gold                 -> COLORS.primary
 *   · dark translucent or solid boxes -> COLORS.glassPanel / glassThin / glassSheet
 *   · white hairlines and greys       -> COLORS.border* / COLORS.text*
 *
 * Left alone: scrims, video and picture boxes, white text on coloured buttons,
 * and the pages that are their own canvas (graph, mesh, office, whiteboard, call).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
process.chdir(path.join(__dirname, '..'));
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const CANVAS =
  /__tests__|\/kg\/|\/mesh\/|agency-world|whiteboard|HandwritingEditor|ScreenBackdrop|GlassesScreen|[Xx]term|generated|bundled|NeuralMesh|InfiniCall|ui-kit\/|BackgroundPanel|-model\.js/;
const all = () =>
  execFileSync(
    'git',
    ['ls-files', 'src/screens', 'src/components', 'src/chat', 'src/user-input', 'src/connection', 'src/secure'],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n');
const files = (process.argv.length > 2 ? process.argv.slice(2) : all()).filter((f) => f.endsWith('.js') && !CANVAS.test(f));
const MEDIA =
  /scrim|backdrop|overlay|modalwrap|modalbg|player|video|audio|pdf|image|img|thumb|poster|scan|camera|canvas|term$|lb|nav$|dur|play|shade|swatch|paper/i;
const ONCOLOR = /btn|button|badge|primary|send|fab|cta|avatar|count|onText|selected|active|lb|scan|play|dur|thumb|step|pillText/i;
const SHEET = /sheet|modal|drawer|dialog|menu|popover|picker|panel|content/i;
const rgba = (s) => {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (!h) return null;
  let x = h[1];
  if (x.length === 3) x = [...x].map((c) => c + c).join('');
  return { r: parseInt(x.slice(0, 2), 16), g: parseInt(x.slice(2, 4), 16), b: parseInt(x.slice(4), 16), a: 1 };
};
const isGold = (c) => c && ((c.r === 212 && c.g === 175 && c.b === 55) || (c.r === 201 && c.g === 162 && c.b === 39));
const skipped = [];
let total = 0;
for (const f of files) {
  let src = fs.readFileSync(f, 'utf8');
  const ast = parse(src, { sourceType: 'module', plugins: ['jsx'] });
  const ed = [];
  const need = new Set();
  const colorNames = new Set(['COLORS']);
  const put = (n, t, ...i) => {
    ed.push([n.start, n.end, t]);
    i.forEach((x) => need.add(x));
  };
  const goldConsts = new Set();
  for (const n of ast.program.body) {
    const d = n.type === 'VariableDeclaration' ? n : null;
    if (d && d.declarations.length === 1 && d.declarations[0].id.name === 'GOLD') {
      const t = src.slice(d.declarations[0].init.start, d.declarations[0].init.end);
      if (/#D4AF37|COLORS\.(primary|gold)/i.test(t)) {
        goldConsts.add('GOLD');
        ed.push([n.start, src[n.end] === '\n' ? n.end + 1 : n.end, '']);
      }
    }
  }
  const keyOf = (p) => {
    // name of the style rule that holds this value
    let q = p.parentPath;
    while (q) {
      if (q.isObjectProperty() && q.node.value.type === 'ObjectExpression') return q.node.key.name || q.node.key.value || '';
      if (q.isJSXOpeningElement()) return 'jsx:' + (q.node.name.name || '');
      q = q.parentPath;
    }
    return '';
  };
  traverse(ast, {
    Identifier(p) {
      if (goldConsts.has(p.node.name) && p.node.name === 'GOLD' && p.isReferencedIdentifier())
        put(
          p.node,
          p.parent.type === 'ObjectProperty' && p.parent.shorthand ? 'GOLD: COLORS.primary' : 'COLORS.primary',
          'COLORS',
        );
    },
    JSXExpressionContainer() {},
    CallExpression(p) {
      const n = p.node;
      if (src.slice(n.callee.start, n.callee.end) !== 'StyleSheet.create') return;
      if (p.getFunctionParent()) return;
      const o = n.arguments[0];
      ed.push([n.start, o.start, 'themedStyles(() => (']);
      ed.push([o.end, n.end, '))']);
      need.add('themedStyles');
    },
    StringLiteral(p) {
      const v = p.node.value;
      const c = rgba(v);
      if (!c) return;
      const par = p.parent;
      const jsx = par.type === 'JSXAttribute';
      const w = (t) => (jsx ? `{${t}}` : t);
      if (par.type === 'ObjectProperty' && par.key === p.node) return;
      if (isGold(c)) {
        put(
          p.node,
          w(c.a === 1 ? 'COLORS.primary' : `withAlpha(COLORS.primary, ${c.a})`),
          'COLORS',
          ...(c.a === 1 ? [] : ['withAlpha']),
        );
        return;
      }
      // find the style property this literal belongs to
      let q = p.parentPath;
      while (q && (q.isConditionalExpression() || q.isLogicalExpression())) q = q.parentPath;
      if (!q || !q.isObjectProperty()) return;
      const prop = q.node.key.name;
      const key = keyOf(q);
      const mx = Math.max(c.r, c.g, c.b),
        mn = Math.min(c.r, c.g, c.b);
      const say = () => skipped.push(`${f.replace('src/', '')}:${p.node.loc.start.line} ${key}.${prop} ${v}`);
      if (prop === 'backgroundColor') {
        if (mx <= 40 && c.a >= 0.15) {
          if (MEDIA.test(key) || MEDIA.test(key.replace('jsx:', ''))) {
            say();
            return;
          }
          if (mx === 0 && c.a >= 0.5) {
            say();
            return;
          }
          const t =
            c.a >= 0.9 && SHEET.test(key) ? 'glassSheet' : mx === 0 ? 'glassThin' : c.a >= 0.45 ? 'glassPanel' : 'glassThin';
          put(p.node, `COLORS.${t}`, 'COLORS');
          return;
        }
        if (mn === 255 && c.a <= 0.1) {
          put(p.node, 'COLORS.glassThin', 'COLORS');
          return;
        }
        return;
      }
      if (/^border(Top|Bottom|Left|Right)?Color$/.test(prop) && mn === 255 && c.a <= 0.25) {
        put(p.node, c.a <= 0.13 ? 'COLORS.border' : 'COLORS.borderStrong', 'COLORS');
        return;
      }
      if (prop === 'color' && mn >= 240) {
        if (ONCOLOR.test(key)) {
          say();
          return;
        }
        put(p.node, 'COLORS.' + (c.a >= 0.86 ? 'text' : c.a >= 0.68 ? 'textSecondary' : 'textMuted'), 'COLORS');
        return;
      }
    },
  });
  // colour names a function shadows are fine: only module COLORS is used
  if (!ed.length) continue;
  const inner = ed.filter(([s, e]) => !ed.some(([a, b]) => a <= s && e <= b && (a !== s || b !== e)));
  ed.length = 0;
  ed.push(...inner);
  ed.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [s, e, t] of ed) src = src.slice(0, s) + t + src.slice(e);
  const rel = (to) => {
    let r = path.relative(path.dirname(f), to).replace(/\\/g, '/');
    return r.startsWith('.') ? r : './' + r;
  };
  const has = (n) => new RegExp(`import[^;]*\\b${n}\\b[^;]*from`).test(src);
  let add = '';
  if (need.has('COLORS') && !has('COLORS')) add += `import { COLORS } from '${rel('src/constants/theme')}';\n`;
  if (need.has('withAlpha') && !has('withAlpha') && !/function withAlpha|const withAlpha/.test(src))
    add += `import { withAlpha } from '${rel('src/theme/color-utils')}';\n`;
  if (need.has('themedStyles') && !has('themedStyles'))
    add += `import { themedStyles } from '${rel('src/theme/themed-styles')}';\n`;
  if (add) {
    const a2 = parse(src, { sourceType: 'module', plugins: ['jsx'] });
    const im = a2.program.body.filter((n) => n.type === 'ImportDeclaration');
    const at = im.length ? im[im.length - 1].end : 0;
    src = src.slice(0, at) + (at ? '\n' : '') + add.trimEnd() + (at ? '' : '\n') + src.slice(at);
  }
  if (!/StyleSheet\./.test(src))
    src = src
      .replace(/\n  StyleSheet,(?=\n)/, '')
      .replace(/(import \{[^}]*?)\bStyleSheet, /, '$1')
      .replace(/(import \{[^}]*?), StyleSheet(?= \})/, '$1');
  parse(src, { sourceType: 'module', plugins: ['jsx'] });
  fs.writeFileSync(f, src);
  total += ed.length;
}
const SKIP =
  /GridScreen|FileViewer|SecureGate|VideoStreamView|whiteboard|ReportDetail|web-surface|ImageViewer|PagePicker|VerdictCard|PropertyDisplay|Launchpad|NotificationDetail|WorkspaceScreen|AnimatedB|\/kg\/|\/mesh\/|__tests__|ui-kit|ScreenBackdrop|AmbientB|BackgroundPanel|-model\.js/;
const log = [];
for (const f of files) {
  if (SKIP.test(f)) continue;
  let s = fs.readFileSync(f, 'utf8');
  const ed = [];
  traverse(parse(s, { sourceType: 'module', plugins: ['jsx'] }), {
    ObjectProperty(p) {
      if (p.node.key.name !== 'backgroundColor') return;
      const v = s.slice(p.node.value.start, p.node.value.end);
      if (/\?/.test(v.replace(/\|\|/g, ''))) return;
      if (
        !/^(withAlpha\(|alpha\(|\()?(colors|COLORS|c|C)\.(surface|surfaceTint|card|elevated|surfaceLight|surfaceDeep|surfaceStrong|muted|background|bg|inputBg|cardBg)\b/.test(
          v,
        )
      )
        return;
      if (/^(colors|COLORS)\.(inputBg|cardBg)\b/.test(v) || /bg \+/.test(v)) return;
      let key = '';
      const par = p.parentPath.parentPath;
      if (par.isObjectProperty()) key = par.node.key.name || '';
      else {
        const a = par.node;
        const t = s.slice(Math.max(0, p.parentPath.node.start - 160), p.parentPath.node.start);
        const m = /(?:styles|st|s|detailStyles)\.(\w+)(?![\s\S]*(?:styles|st|s|detailStyles)\.\w)/.exec(t);
        key = m ? m[1] : '';
      }
      const base = /^(COLORS)/.test(v) || /\(COLORS/.test(v) ? 'COLORS' : /colors/.test(v) ? 'colors' : 'COLORS';
      const t =
        /toast|fab|selbar|flash|zoom|menu|pop|dropdown|sheet|modal(?!input)|swipe|card$/i.test(key) &&
        !/tplCard|emptyCard/.test(key) &&
        !(/card$/i.test(key) && !/swipe/i.test(f + key))
          ? 'glassSheet'
          : /input|chip|pill|btn|button|badge|tag|option|quick|tool|row|pre|log|step|box|check|raw|head|tint/i.test(key)
            ? 'glassThin'
            : 'glassPanel';
      ed.push([p.node.value.start, p.node.value.end, base + '.' + t]);
      log.push(`${f.slice(4)} [${key}] ${v} -> ${t}`);
    },
  });
  if (!ed.length) continue;
  for (const [a, b, t] of ed.sort((x, y) => y[0] - x[0])) s = s.slice(0, a) + t + s.slice(b);
  fs.writeFileSync(f, s);
}
console.log(
  `glass-styles: ${total + log.length} changes in ${files.length} files; left alone: ${skipped.length} (scrims, media, text on colour)`,
);
if (process.env.VERBOSE) console.log([...log, ...skipped].join('\n'));
