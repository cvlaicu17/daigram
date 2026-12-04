// packages.mjs — code model → a package map (x.daigram.json), the "library" view:
//
//   every Java package  = an expandable box holding its classes (packages are flat at the root, named relative to the
//                         common prefix; a zone groups the packages that share a first segment)
//   every Java type     = a list box inside its package; its fields and methods are the list's items
//   import arrows       = class → class, one per `import` of another type of the scanned code (tag "imports")
//   specter arrows      = method item → the member (field / method) of ANOTHER type it uses (tag: calls / reads /
//                         writes / creates), or → the type itself when it only constructs it
//
// Every package, type, member and arrow gets details. The plain facts (signature, file:line, what kind of use) come
// from the code; the prose comes from a descriptions file (opts.desc), written by someone who read the code:
//   { packages:{pkg:text}, classes:{fqn:{d,pts?}}, members:{"fqn#id":text}, imports:{"A -> B":text}, uses:{"A#id -> B#id":text} }
// Anything missing there falls back to the Javadoc, then to a plain generated sentence.
import fs from 'node:fs';
import path from 'node:path';
import { buildRoot } from './build.mjs';

const CELL = 50, GAP = 5;
const VIS = { public: '+', protected: '#', private: '-' };
const vis = mods => VIS[mods.find(x => VIS[x])] || '~';
const html = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const shortType = (t, max = 28) => { const s = String(t || '').replace(/\b(?:[a-z][a-z0-9_]*\.)+(?=[A-Z])/g, ''); return s.length > max ? s.slice(0, max - 1) + '…' : s; };
const idOf = s => s.replace(/[^A-Za-z0-9_-]/g, '_');
// injects = an argument of a call / constructor that the callee stores in this field (not a call of the field)
const USE_VERB = { calls: 'calls', reads: 'reads', writes: 'writes', instantiates: 'creates', refs: 'calls', injects: 'injects' };
const USE_ORDER = ['calls', 'writes', 'injects', 'reads', 'creates'];

// The items of a type's list box, in order: fields, then constructors and methods (initializer blocks are left out).
export function itemsOf(T) {
  const out = [];
  for (const f of T.fields) out.push({ id: f.id, kind: f.enumConst ? 'constant' : 'field', text: `${vis(f.mods)} ${f.name} : ${shortType(f.type, 22)}`, m: f, sig: f.text || `${f.type} ${f.name}` });
  for (const m of T.methods) if (m.kind !== 'init') {
    const params = (m.params || []).map(p => shortType(p.type, 16)).join(', ');
    const name = m.kind === 'ctor' ? 'new ' + T.simple : m.name;
    out.push({ id: m.id, kind: m.kind === 'ctor' ? 'constructor' : 'method', text: `${vis(m.mods)} ${name}(${params})`.replace(/(.{46}).+(\))$/, '$1…$2'), m, sig: m.sig });
  }
  return out;
}

// The imports of every source file, as fqns of the scanned types (static imports count for their type; wildcard
// imports of a scanned package are reported, not drawn).
function importsByFile(model, roots) {
  const fqns = new Set(model.types.map(t => t.fqn)), out = new Map(), wild = [];
  const files = new Map(); for (const t of model.types) if (!t.outer) files.set(t.file, t);
  for (const [rel, T] of files) {
    const abs = roots.map(r => path.join(r, rel)).find(f => fs.existsSync(f)); if (!abs) continue;
    const src = fs.readFileSync(abs, 'utf8'), set = new Set();
    for (const m of src.matchAll(/^\s*import\s+(static\s+)?([\w.]+?)(\.\*)?\s*;/gm)) {
      let q = m[2]; if (m[3]) { if ([...fqns].some(f => f.startsWith(q + '.'))) wild.push(T.fqn + ' imports ' + q + '.*'); continue; }
      if (m[1]) q = q.slice(0, q.lastIndexOf('.'));   // import static a.b.C.member → a.b.C
      while (q && !fqns.has(q) && q.includes('.')) q = q.slice(0, q.lastIndexOf('.'));   // a.b.C.Inner.member → the deepest scanned type
      if (fqns.has(q) && q !== T.fqn) set.add(q);
    }
    out.set(T.fqn, [...set].sort());
  }
  return { imports: out, wild };
}

export function emitPackages(model, { title = 'Library', roots = [], desc = {}, intro } = {}) {
  const D = { packages: {}, classes: {}, members: {}, imports: {}, uses: {}, ...desc };
  const types = model.types.filter(t => t.kind !== 'annotation'), byFqn = new Map(types.map(t => [t.fqn, t]));
  const pkgs = [...new Set(types.map(t => t.pkg))].sort();
  const common = (() => { const p = pkgs.map(x => x.split('.')); let i = 0; while (p.every(x => x[i] !== undefined && x[i] === p[0][i]) && i < Math.min(...p.map(x => x.length))) i++; return p[0].slice(0, i).join('.'); })();
  const rel = pkg => pkg === common ? '(' + common.split('.').pop() + ')' : pkg.slice(common.length + 1);
  const pkgId = pkg => 'p_' + idOf(pkg === common ? '_base' : rel(pkg));
  const typeId = T => idOf(T.fqn.slice(T.pkg.length + 1));   // Outer.Inner → Outer_Inner
  const fidOf = T => pkgId(T.pkg) + '/' + typeId(T);
  const items = new Map(types.map(T => [T.fqn, itemsOf(T)]));
  const itemIx = new Map(); for (const [f, its] of items) its.forEach((it, i) => itemIx.set(f + '#' + it.id, i));

  // ---------- boxes ----------
  const root = { grid: { cols: 40, rows: 20, cell: CELL, gap: GAP }, boxes: {}, wires: [], zones: [], desc: {}, flows: [] };
  const PKG_W = 7, PKG_H = 2, ROW_W = 34;   // collapsed package; a package's classes wrap at ~ROW_W cells
  const typeBox = T => {
    const its = items.get(T.fqn), longest = Math.max(T.simple.length + 4, ...its.map(i => i.text.length));
    const cw = Math.max(5, Math.min(10, Math.ceil((longest * 6.4 + 34) / CELL)));
    const ch = Math.max(2, Math.ceil((21 + 12 + 6 + Math.max(1, its.length) * 15.65 + 6) / CELL));   // title + subtitle, then one 10.5px/1.3 line per item
    const nf = T.fields.length, nm = its.length - nf, s = `${T.kind}${T.outer ? ' in ' + T.outer.split('.').pop() : ''} · ${nf} field${nf === 1 ? '' : 's'} · ${nm} method${nm === 1 ? '' : 's'}`;
    return { n: T.outer ? T.fqn.slice(T.pkg.length + 1) : T.simple, s, cls: { interface: 'violet', record: 'yellow', enum: 'yellow' }[T.kind] || 'blue', col: 0, row: 0, cw, ch, kind: 'list', items: its.map(i => i.text) };
  };
  const pkgBoxes = [];
  for (const pkg of pkgs) {
    const ts = types.filter(t => t.pkg === pkg).sort((a, b) => (a.outer ? 1 : 0) - (b.outer ? 1 : 0) || a.fqn.localeCompare(b.fqn));
    const sub = { boxes: {}, desc: {} };
    let x = 1, y = 1, rowH = 0, w = 0;
    for (const T of ts) { const b = typeBox(T);
      if (x > 1 && x + b.cw > ROW_W) { x = 1; y += rowH + 3; rowH = 0; }
      b.col = x; b.row = y; sub.boxes[typeId(T)] = b; x += b.cw + 3; w = Math.max(w, x - 2); rowH = Math.max(rowH, b.ch); }
    const box = { n: rel(pkg), s: `package · ${ts.length} type${ts.length === 1 ? '' : 's'}`, cls: '', col: 0, row: 0, cw: PKG_W, ch: PKG_H, ecw: w + 2, ech: y + rowH + 1, sub };
    pkgBoxes.push([pkg, box]);
  }
  // root: the packages in a grid, by name (so a package sits next to its sub-packages: helpers, helpers.geo, …)
  const PER_ROW = 6;
  pkgBoxes.forEach(([pkg, b], i) => { b.col = 2 + (i % PER_ROW) * (PKG_W + 3); b.row = 2 + Math.floor(i / PER_ROW) * (PKG_H + 3); root.boxes[pkgId(pkg)] = b; });
  const gy = 2 + Math.ceil(pkgBoxes.length / PER_ROW) * (PKG_H + 3);
  root.grid.cols = PER_ROW * (PKG_W + 3) + 4; root.grid.rows = gy + 1;

  // ---------- details ----------
  const docOf = x => (x && x.doc ? String(x.doc).replace(/\s+/g, ' ').trim() : '');
  // The pane shows pts under "What it does": only written descriptions go there. Facts from the code (declaration,
  // file:line) go in the code block below it.
  for (const pkg of pkgs) {
    const ts = types.filter(t => t.pkg === pkg && !t.outer);
    root.desc[pkgId(pkg)] = { cat: 'package', d: html(D.packages[pkg] || `Package ${pkg}: ${ts.map(t => t.simple).join(', ')}.`), code: html('package ' + pkg + ';') };
  }
  const descs = [];   // [fid, item|undefined, desc] — written after the boxes exist
  // todo: every text the descriptions file can give, with what it is about (for whoever writes them)
  const todo = { packages: pkgs.map(p => ({ key: p, types: types.filter(t => t.pkg === p).map(t => t.fqn.slice(p.length + 1)) })), classes: [], members: [], imports: [], uses: [] };
  for (const T of types) {
    const c = D.classes[T.fqn] || {}, its = items.get(T.fqn), fid = fidOf(T);
    todo.classes.push({ key: T.fqn, kind: T.kind, file: T.file, line: T.line });
    for (const it of its) todo.members.push({ key: T.fqn + '#' + it.id, kind: it.kind, sig: it.sig, line: it.m.line });
    descs.push([fid, undefined, { cat: T.kind, d: html(c.d || docOf(T) || `${T.kind} ${T.simple}.`),
      ...(c.pts && c.pts.length ? { pts: c.pts.map(html) } : {}),
      code: html([`${T.mods.join(' ')} ${T.kind} ${T.simple}${T.typeParams || ''}`.trim()
        + (T.extends && T.extends.length ? ' extends ' + T.extends.map(f => f.split('.').pop()).join(', ') : '')
        + (T.implements && T.implements.length ? ' implements ' + T.implements.map(f => f.split('.').pop()).join(', ') : ''),
        `// ${T.file}:${T.line}`].join('\n')) }]);
    its.forEach((it, i) => descs.push([fid, i, { cat: it.kind, d: html(D.members[T.fqn + '#' + it.id] || docOf(it.m) || `${it.kind} ${it.m.name}.`),
      code: html(it.sig + '\n// ' + T.file + ':' + it.m.line) }]));
  }

  // ---------- import arrows ----------
  const { imports, wild } = importsByFile(model, roots);
  let n = 0;
  for (const [from, list] of imports) for (const to of list) {
    if (!byFqn.has(to)) continue;
    const A = byFqn.get(from), B = byFqn.get(to), key = from + ' -> ' + to;
    todo.imports.push({ key, file: A.file });
    root.wires.push({ from: fidOf(A), to: fidOf(B), kind: 'dependency', tag: 'imports', _desc: { cat: 'import', d: html(D.imports[key] || `${A.simple} imports ${B.simple}.`), code: html(`import ${to};\n// in ${A.file}`) } });
    n++;
  }
  // ---------- specter arrows: a method → what it uses in another type ----------
  const uses = new Map();
  for (const e of model.edges) {
    const verb = USE_VERB[e.kind]; if (!verb || !e.from.m || e.from.t === e.to.t) continue;
    const A = byFqn.get(e.from.t), B = byFqn.get(e.to.t); if (!A || !B) continue;
    const fi = itemIx.get(e.from.t + '#' + e.from.m); if (fi === undefined) continue;
    const ti = e.to.m ? itemIx.get(e.to.t + '#' + e.to.m) : undefined; if (e.to.m && ti === undefined) continue;
    const k = e.from.t + '#' + e.from.m + ' -> ' + e.to.t + (e.to.m ? '#' + e.to.m : '');
    const u = uses.get(k) || uses.set(k, { A, B, fi, ti, verbs: new Set(), lines: new Set() }).get(k);
    u.verbs.add(verb); (e.lines || []).forEach(l => u.lines.add(l));
  }
  for (const [k, u] of uses) {
    const verb = USE_ORDER.find(v => u.verbs.has(v)), fromIt = items.get(u.A.fqn)[u.fi], toIt = u.ti !== undefined ? items.get(u.B.fqn)[u.ti] : null;
    const what = toIt ? `${u.B.simple}.${toIt.m.name}${toIt.kind === 'field' || toIt.kind === 'constant' ? '' : '()'}` : `a new ${u.B.simple}`;
    const w = { from: fidOf(u.A), fromItem: u.fi, to: fidOf(u.B), kind: verb === 'reads' ? 'dependency' : verb === 'creates' ? 'create' : verb === 'injects' ? 'async' : 'sync', tag: verb, label: verb,
      _desc: { cat: [...u.verbs].sort((a, b) => USE_ORDER.indexOf(a) - USE_ORDER.indexOf(b)).join(' · '),
        d: html(D.uses[k] || `${u.A.simple}.${fromIt.m.name}() ${verb} ${what}.`),
        code: html(`// ${u.A.file}, line${u.lines.size > 1 ? 's' : ''} ${[...u.lines].sort((a, b) => a - b).join(', ')}`) } };
    if (u.ti !== undefined) w.toItem = u.ti;
    todo.uses.push({ key: k, what: `${u.A.simple}.${fromIt.m.name}() ${[...u.verbs].join('/')} ${what}`, file: u.A.file, lines: [...u.lines].sort((a, b) => a - b) });
    root.wires.push(w);
  }
  // the arrows' details become setDesc commands too (build.mjs writes them after the arrows exist)
  root.wires.forEach((w, i) => { descs.push(['#w' + i, undefined, w._desc]); delete w._desc; });
  root.details = descs;

  const stats = { packages: pkgs.length, types: types.length, items: [...items.values()].reduce((a, l) => a + l.length, 0), imports: n, specters: uses.size, wildcardImports: wild };
  return {
    daigram: 1, title,
    intro: intro || `${title} — every package is an expandable box (⤢) holding its classes; a class lists its fields and methods. <span class="note">dashed → imports another class · click a method or field: its specter arrows show what it uses in other classes (blue calls · dashed reads · writes · creates) · click any arrow for how the two interact</span>`,
    root: buildRoot(root), stats, todo,
  };
}
