// emit.mjs — code model → daigram source (x.daigram.json)
//
// Every class is an expandable box; its sub-canvas holds one box per field, per method / constructor and per nested type.
// Arrows are written at the root level with slash paths ("Cls/m_foo" → "Other/f_bar"); the engine draws one only when both
// ends are visible, so the collapsed picture is the class-level overview and expanding classes reveals the member detail.

const GRID = { cell: 50, gap: 5 };
const FW = 8, MW = 10, CHAN = 5;          // field box width, method box width, channel between the two columns
const BOXH = 1, PITCH = 2;                // member box height, row pitch (1 spare row = routing channel)
const CLASS_W = 5, CLASS_H = 2;           // collapsed class box
const VIS = { public: '+', protected: '#', private: '-' };

const simpleName = t => t.replace(/<.*>/g, '').split('.').pop();
function shortType(t, max = 30) {
  let s = t.replace(/\b(?:[a-z][a-z0-9_]*\.)+(?=[A-Z])/g, '');     // strip package prefixes
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
const vis = m => VIS[m.find(x => VIS[x])] || '~';
const esc = s => String(s ?? '');

export function emitDaigram(model, opts = {}) {
  const { title = 'Java classes', intro = '', hideReads = false } = opts;
  const types = new Map(model.types.map(t => [t.fqn, t]));

  // ---------- ids ----------
  const topLevel = model.types.filter(t => !t.outer);
  const used = new Set(); const idOf = new Map();
  for (const t of topLevel) {
    let id = t.simple; if (used.has(id)) id = t.simple + '_' + t.pkg.split('.').pop(); while (used.has(id)) id += 'x';
    used.add(id); idOf.set(t.fqn, id);
  }
  const typeId = t => { if (idOf.has(t.fqn)) return idOf.get(t.fqn); const id = t.simple; idOf.set(t.fqn, id); return id; };
  const typePath = fqn => { const t = types.get(fqn); return t.outer ? typePath(t.outer) + '/' + typeId(t) : typeId(t); };
  const topOf = fqn => { let t = types.get(fqn); while (t.outer) t = types.get(t.outer); return t; };
  const pathOf = ref => ref.m ? typePath(ref.t) + '/' + ref.m : typePath(ref.t);
  // nested type ids must be unique inside the parent (member ids start with f_/m_, so only nested-vs-nested can clash)
  for (const t of model.types) if (t.outer) { const sib = types.get(t.outer).inner; const dup = sib.filter(x => types.get(x).simple === t.simple); if (dup.length > 1) idOf.set(t.fqn, t.simple + '_' + dup.indexOf(t.fqn)); else idOf.set(t.fqn, t.simple); }

  // ---------- edge indexes (for badges + details) ----------
  const E = model.edges.filter(e => !(hideReads && e.kind === 'reads'));
  const by = (kind, f) => { const m = new Map(); for (const e of E) if (e.kind === kind) { const k = f(e); (m.get(k) || m.set(k, []).get(k)).push(e); } return m; };
  const key = r => r.t + '#' + (r.m || '');
  const writesTo = by('writes', e => key(e.to)), readsTo = by('reads', e => key(e.to)), injectsTo = by('injects', e => key(e.to));
  const callsTo = by('calls', e => key(e.to)), refsTo = by('refs', e => key(e.to)), instTo = by('instantiates', e => key(e.to));
  const outOf = (kind) => by(kind, e => key(e.from));
  const overTo = by('overrides', e => key(e.to)), overFrom = outOf('overrides');
  const callsFrom = outOf('calls'), readsFrom = outOf('reads'), writesFrom = outOf('writes'), instFrom = outOf('instantiates'), injFrom = outOf('injects'), refsFrom = outOf('refs');
  const memberName = (t, mid) => { const T = types.get(t); if (!mid) return T.simple; const f = T.fields.find(x => x.id === mid); if (f) return T.simple + '.' + f.name; const m = T.methods.find(x => x.id === mid); return T.simple + '.' + (m.kind === 'ctor' ? 'new ' + T.simple : m.name) + '()'; };
  const names = (arr, pick) => [...new Set(arr.map(pick))];
  const lim = (a, n = 14) => a.length > n ? [...a.slice(0, n), `… +${a.length - n} more`] : a;

  // ---------- "set at" badge: when does a field get its real value? ----------
  function fieldBadge(T, f) {
    if (f.enumConst) return 'constant';
    if (f.component) return 'ctor (record)';
    const ws = writesTo.get(key({ t: T.fqn, m: f.id })) || [];
    const ij = injectsTo.get(key({ t: T.fqn, m: f.id })) || [];
    const own = ws.filter(e => e.from.t === T.fqn);
    const ctor = own.filter(e => { const m = T.methods.find(x => x.id === e.from.m); return m && m.kind === 'ctor'; });
    const late = own.filter(e => { const m = T.methods.find(x => x.id === e.from.m); return m && (m.kind === 'method'); });
    const ext = ws.filter(e => e.from.t !== T.fqn);
    const parts = [];
    if (f.init.kind === 'value') parts.push('decl');
    else if (f.init.kind === 'empty') parts.push('empty at decl');
    if (ctor.length) parts.push('ctor');
    if (late.length) parts.push('late: ' + lim(names(late, e => T.methods.find(x => x.id === e.from.m).name + '()'), 2).join(', '));
    if (ext.length) parts.push('by ' + lim(names(ext, e => memberName(e.from.t, e.from.m)), 1).join(', '));
    if (!parts.length) parts.push(f.mods.includes('final') && !ij.length ? 'decl' : (ij.length ? 'injected' : 'never set'));
    return parts.join(' · ');
  }

  // ---------- member boxes ----------
  const clsOfType = t => ({ class: 'blue', interface: 'violet', enum: 'yellow', record: '', annotation: 'violet' }[t.kind] || 'blue');
  const desc = {};   // fid → details
  const memberLines = (arr, f, n) => lim(names(arr || [], f), n);

  // ---------- details pane: one plain summary sentence on top, facts below ----------
  // The pane writes these strings with innerHTML, so everything is HTML-escaped (generics like List<String> must survive).
  const html = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const an = w => (/^[aeiou]/i.test(w) ? 'an ' : 'a ') + w;
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const sentence = s => (/[.!?…]$/.test(s) ? s : s + '.');
  const listOf = (a, n = 3) => a.length <= n ? a.join(', ').replace(/, ([^,]+)$/, a.length > 1 ? ' and $1' : ', $1') : `${a.slice(0, n).join(', ')} and ${a.length - n} more`;
  function docInfo(doc) {   // javadoc → its first sentence (the author's own words) and whatever follows it
    const clean = (doc || '').split(/\s@\w+/)[0].trim();
    if (!clean) return { first: '', rest: '' };
    const m = clean.match(/^(.+?[.!?])(\s+|$)/); let first = m ? m[1] : clean;
    if (first.length > 110 || /;/.test(first.slice(20, 110))) {   // keep the top line a complete, minimal thought: stop at the first ; else at a word; the full text goes in "Doc:"
      const semi = first.slice(0, 110).search(/;/);
      return { first: semi > 20 ? first.slice(0, semi) : first.slice(0, 109).replace(/[\s,;:]+\S*$/, '') + '…', rest: clean, cut: true };
    }
    return { first, rest: clean.slice(first.length).trim() };
  }
  function mkDesc(cat, summary, di, pts, loc, code) {
    return { cat, d: html(summary), pts: [...pts, ...(di.rest ? ['doc: ' + di.rest] : []), 'defined at: ' + loc].map(html), code: html(code) };
  }
  const visWord = m => ({ '+': 'Public', '#': 'Protected', '-': 'Private', '~': 'Package-private' })[vis(m)];
  function lifeSentence(T, f, badge) {   // "when does it get its value?" in words
    const words = badge.split(' · ').map(p => {
      if (p === 'decl') return f.mods.includes('final') ? 'fixed where it is declared' : 'given its value where it is declared';
      if (p === 'empty at decl') return /\bnull\b/.test(f.init.node ? f.init.node.text : '') ? 'starts empty' : 'starts at its default value';
      if (p === 'ctor') return 'set in the constructor';
      if (p === 'ctor (record)') return 'set when the record is created';
      if (p === 'never set') return 'never assigned';
      if (p === 'injected') return 'handed in from outside';
      let m = p.match(/^late: (.*)$/); if (m) return 'filled in later by ' + m[1];
      m = p.match(/^by (.*)$/); if (m) return 'assigned from outside by ' + m[1];
      return p;
    });
    return sentence(cap(words.join(', ')));
  }
  const localName = (T, ref) => ref.t === T.fqn ? memberName(ref.t, ref.m).split('.').pop() : memberName(ref.t, ref.m);
  function summaryField(T, f, badge, di) {
    const cbType = model.types.find(t => t.kind === 'interface' && t.simple === f.type.replace(/<.*>/, '') && t.methods.some(mm => hookInfo(t, mm, key({ t: t.fqn, m: mm.id }))));
    const what = di.first ? sentence(di.first) : cbType ? `Holds the callback object that outside code plugs in (${cbType.simple}).` : f.enumConst ? `One of the fixed values of ${T.simple}.`
      : f.mods.includes('static') && f.mods.includes('final') ? `A constant of type ${shortType(f.type, 28)}.` : `Holds ${an(shortType(f.type, 28))}.`;
    return f.enumConst ? what : `${what} ${lifeSentence(T, f, badge)}`;
  }
  // An interface method that the code CALLS but outside code implements is a notification hook: the library "wakes" whoever plugged in.
  function hookInfo(T, m, k) {
    if (T.kind !== 'interface' || m.kind !== 'method' || m.mods.includes('static')) return null;
    if (!(callsTo.get(k) || []).some(e => topOf(e.from.t).fqn !== topOf(T.fqn).fqn)) return null;   // nobody calls it from another class
    const real = [...new Set((overTo.get(k) || []).map(e => types.get(e.from.t).simple).filter(n => !/noop/i.test(n)))];
    const emptyDefault = m.body && !m.body.namedChildren.some(c => !/comment/.test(c.type));
    return 'Notification hook for outside code' + (real.length ? `, implemented by ${listOf(real)}` : emptyDefault ? ' (does nothing by default)' : '') + '.';
  }
  function summaryMethod(T, m, k, di) {
    const hook = hookInfo(T, m, k);
    if (hook) return `${hook} Called by ${listOf(names(callsTo.get(k) || [], e => memberName(e.from.t, e.from.m)))}.`;
    const core = summaryMethodCore(T, m, k, di);
    const hs = hooksCalled(k);   // the caller's side of a hook: say that this method is what notifies outside code
    return hs.length ? `${core} Notifies outside code through ${listOf(hs)}.` : core;
  }
  const isHookEdge = e => { const TT = types.get(e.to.t), mm = TT.methods.find(x => x.id === e.to.m); return !!(mm && hookInfo(TT, mm, key(e.to))); };
  const plainCalls = k => { const a = (callsFrom.get(k) || []).filter(e => !isHookEdge(e)); return a.length ? a : undefined; };   // calls minus hook notifications (those get their own sentence)
  function hooksCalled(k) { return [...new Set((callsFrom.get(k) || []).filter(isHookEdge).map(e => memberName(e.to.t, e.to.m)))]; }
  function summaryMethodCore(T, m, k, di) {
    if (di.first) return sentence(di.first);
    const ov = overFrom.get(k);   // fulfils a supertype's method: say which one (that is the point of an implementation)
    if (ov && m.kind === 'method') {
      const cf0 = plainCalls(k);
      return `Implements ${listOf(names(ov, e => memberName(e.to.t, e.to.m)))}.` + (cf0 ? ` Calls ${listOf(names(cf0, e => localName(T, e.to)))}.` : '');
    }
    if (m.kind === 'ctor') return `Builds a new ${T.simple}.`;
    if (m.kind === 'init') return m.mods.includes('static') ? 'Runs once, when the class is first loaded.' : 'Runs every time an object is created.';
    const own = a => (a || []).filter(e => e.to.t === T.fqn), cf = plainCalls(k), inf = instFrom.get(k);
    const rd = [...new Set(own(readsFrom.get(k)).map(e => e.to.m))], wr = [...new Set(own(writesFrom.get(k)).map(e => e.to.m))];
    const fname = id => id.replace(/^f_/, '');
    if (!cf && !inf && !m.abstract && m.returnType && m.returnType !== 'void' && !m.params.length && rd.length === 1 && !wr.length) return `Returns ${fname(rd[0])}.`;
    if (!cf && !inf && m.returnType === 'void' && m.params.length === 1 && wr.length === 1) return `Sets ${fname(wr[0])}.`;
    const ret = m.returnType && m.returnType !== 'void' ? ` returning ${shortType(m.returnType, 24)}` : '';
    const base = `${visWord(m.mods)} ${m.mods.includes('static') ? 'static ' : ''}${m.abstract ? 'abstract ' : ''}method${ret}.`;
    return cf ? `${base} Calls ${listOf(names(cf, e => localName(T, e.to) + (e.to.m ? '' : '')))}.` : base;
  }
  // A callback interface: the library CALLS its methods to tell outside code that something happened. Say that — it is what the interface is for.
  function callbackInfo(T) {
    if (T.kind !== 'interface') return null;
    const ms = T.methods.filter(m => m.kind === 'method' && !m.mods.includes('static'));
    const hooks = ms.filter(m => hookInfo(T, m, key({ t: T.fqn, m: m.id })));
    if (!hooks.length) return null;
    const event = m => m.name.replace(/^on(?=[A-Z])/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
    const events = ms.map(event);
    const allNoop = ms.every(m => m.body && !m.body.namedChildren.some(c => !/comment/.test(c.type)));
    const shown = events.length <= 5 ? listOf(events, 5) : `${events.slice(0, 4).join(', ')} and ${events.length - 4} more`;
    const callers = [...new Set(hooks.flatMap(m => (callsTo.get(key({ t: T.fqn, m: m.id })) || []).map(e => topOf(e.from.t).simple)))].filter(n => n !== topOf(T.fqn).simple);
    // where outside code hands an instance in: a public method / constructor that stores a parameter of this type into a field
    const plug = [], dn = X => (X.outer ? types.get(X.outer).simple + '.' : '') + X.simple;   // Outer.Inner: two classes are called Builder
    for (const X of model.types) for (const m of X.methods) {
      if (!m.mods.includes('public') && X.kind !== 'interface') continue;
      if ((m.flows || []).some(f => m.paramTypes && m.paramTypes[f.param] === T.fqn)) plug.push(m.kind === 'ctor' ? `new ${dn(X)}(${m.params.length > 2 ? '…' : m.params.map(q => shortType(q.type, 18)).join(', ')})` : `${dn(X)}.${m.name}(${m.params.map(q => shortType(q.type, 18)).join(', ')})`);
    }
    const noopOnly = (model.types.filter(x => x.implements.includes(T.fqn) || x.extends.includes(T.fqn))).every(x => /noop/i.test(x.simple));
    const implBy = model.types.filter(x => x.implements.includes(T.fqn) || x.extends.includes(T.fqn)).map(x => x.simple);
    const pts = ['events: ' + events.join(', ')];
    if (callers.length) pts.push('called by: ' + listOf(callers, 6));
    if (plug.length) pts.push('outside code plugs in through: ' + lim(plug, 4).join(', '));
    if (implBy.length) pts.push('implemented by: ' + lim(implBy, 8).join(', ') + (noopOnly ? ' (does nothing). The real implementations live outside the scanned code' : ''));
    return { summary: `The library calls these to tell outside code that something happened (${shown}).${allNoop ? ' All do nothing unless overridden.' : ''}`, pts };
  }
  function summaryClass(T, di) {
    if (di.first) return sentence(di.first);
    const nF = T.fields.length, nM = T.methods.filter(m => m.kind !== 'init').length;
    const head = T.kind === 'interface' ? `An interface with ${pl(nM, 'method')}.` : T.kind === 'enum' ? `An enum with ${pl(nF, 'value')}.`
      : T.kind === 'record' ? `A record (plain data) with ${pl(nF, 'field')}.` : `${cap(an(T.mods.includes('abstract') ? 'abstract class' : T.kind))} with ${pl(nF, 'field')} and ${pl(nM, 'method')}.`;
    const creates = [...new Set(E.filter(e => e.kind === 'instantiates' && e.from.t === T.fqn && e.to.t !== T.fqn).map(e => types.get(e.to.t).simple))];
    const impl = model.types.filter(x => x.implements.includes(T.fqn) || x.extends.includes(T.fqn)).map(x => x.simple);
    const usedBy = [...new Set(E.filter(e => e.to.t === T.fqn && e.from.t !== T.fqn && !/^(extends|implements)$/.test(e.kind)).map(e => topOf(e.from.t).simple))].filter(n => n !== topOf(T.fqn).simple);
    return creates.length ? `${head} Creates ${listOf(creates)}.` : impl.length ? `${head} Implemented by ${listOf(impl)}.` : usedBy.length ? `${head} Used by ${listOf(usedBy)}.` : head;
  }

  function buildType(T, level) {   // → box object for T (with sub), pushes DESC into `desc` under the root-relative path
    const path = typePath(T.fqn);
    const sub = { grid: { cols: 1, rows: 1, cell: GRID.cell, gap: GRID.gap }, boxes: {}, wires: [], zones: [], desc: {}, flows: [] };
    const fields = T.fields, methods = [...T.methods].sort((a, b) => rank(a) - rank(b) || a.line - b.line);
    function rank(m) { if (m.kind === 'init') return 0; if (m.kind === 'ctor') return 1; const v = vis(m.mods); return { '+': 2, '#': 3, '~': 4, '-': 5 }[v]; }
    let y = 0;
    fields.forEach((f, i) => {
      const id = f.id; const badge = fieldBadge(T, f);
      const mods = [vis(f.mods), f.mods.includes('static') ? 'static' : '', f.mods.includes('final') ? 'final' : '', f.mods.includes('volatile') ? 'volatile' : ''].filter(Boolean).join(' ');
      sub.boxes[id] = { n: `${vis(f.mods)} ${f.name} : ${shortType(f.type, 22)}`, s: badge, cls: 'yellow', col: 0, row: i * PITCH, cw: FW, ch: BOXH };
      const k = key({ t: T.fqn, m: id });
      const pts = ['declared as: ' + `${mods} ${f.type}`.trim(), 'set at: ' + badge];
      if (f.init.kind !== 'none') pts.push('initializer: ' + (f.init.node ? f.init.node.text.replace(/\s+/g, ' ').slice(0, 80) : ''));
      const w = writesTo.get(k); if (w) pts.push('written by: ' + memberLines(w, e => memberName(e.from.t, e.from.m), 8).join(', '));
      const ij = injectsTo.get(k); if (ij) pts.push('injected by: ' + lim(ij.map(e => `${memberName(e.from.t, e.from.m)} ← ${e.label}`), 6).join('; '));
      const r = readsTo.get(k); if (r) pts.push('read by: ' + memberLines(r, e => memberName(e.from.t, e.from.m), 8).join(', '));
      const di = docInfo(f.doc);
      desc[path + '/' + id] = mkDesc(f.enumConst ? 'enum constant' : 'field', summaryField(T, f, badge, di), di, pts, `${T.file}:${f.line}`, f.text);
    });
    const mx = FW + CHAN;
    methods.forEach((m, i) => {
      const id = m.id; const k = key({ t: T.fqn, m: id });
      const ptypes = m.params.map(p => shortType(p.type, 14)).join(', ');
      const nm = m.kind === 'ctor' ? `new ${T.simple}` : m.name;
      const clsM = m.kind === 'ctor' ? 'violet' : (m.kind === 'init' ? 'red' : 'blue');
      const flags = [m.mods.includes('static') ? 'static' : '', m.abstract && m.kind === 'method' ? 'abstract' : ''].filter(Boolean).join(' ');
      const subt = (m.kind === 'method' && m.returnType !== 'void' ? '→ ' + shortType(m.returnType, 22) : '') + (flags ? (m.returnType !== 'void' && m.kind === 'method' ? ' · ' : '') + flags : '');
      sub.boxes[id] = { n: m.kind === 'init' ? m.name : `${vis(m.mods)} ${nm}(${ptypes})`.replace(/(.{44}).+(\))$/, '$1…$2'), s: subt, cls: clsM, col: mx, row: i * PITCH, cw: MW, ch: BOXH };
      const pts = [];
      const cf = callsFrom.get(k); if (cf) pts.push('calls: ' + memberLines(cf, e => memberName(e.to.t, e.to.m), 10).join(', '));
      const ct = callsTo.get(k); if (ct) pts.push('called by: ' + memberLines(ct, e => memberName(e.from.t, e.from.m), 10).join(', '));
      const hc = hooksCalled(k); if (hc.length) pts.push('notifies outside code: ' + hc.join(', '));
      const rf = refsFrom.get(k); if (rf) pts.push('passes references: ' + lim(rf.map(e => e.label), 6).join(', '));
      const ov = overFrom.get(k); if (ov) pts.push('implements: ' + memberLines(ov, e => memberName(e.to.t, e.to.m), 4).join(', '));
      const oi = overTo.get(k); if (oi) pts.push('implemented by: ' + memberLines(oi, e => memberName(e.from.t, e.from.m), 8).join(', '));
      const rt = refsTo.get(k); if (rt) pts.push('referenced by: ' + memberLines(rt, e => `${memberName(e.from.t, e.from.m)} as ${e.label}`, 6).join(', '));
      const inf = instFrom.get(k); if (inf) pts.push('instantiates: ' + memberLines(inf, e => simpleName(e.to.t.split('.').pop()), 12).join(', '));
      const jf = injFrom.get(k); if (jf) pts.push('injects: ' + lim(jf.map(e => `${e.label} → ${memberName(e.to.t, e.to.m)}`), 8).join('; '));
      const wf = writesFrom.get(k); if (wf) pts.push('writes: ' + memberLines(wf, e => memberName(e.to.t, e.to.m), 10).join(', '));
      const rd = readsFrom.get(k); if (rd) pts.push('reads: ' + memberLines(rd, e => memberName(e.to.t, e.to.m), 10).join(', '));
      let di = docInfo(m.doc);
      if (hookInfo(T, m, k)) di = { first: '', rest: di.cut ? di.rest : [di.first, di.rest].filter(Boolean).join(' ') };
      desc[path + '/' + id] = mkDesc(m.kind === 'ctor' ? 'constructor' : m.kind === 'init' ? 'initializer block' : 'method', summaryMethod(T, m, k, di), di, pts, `${T.file}:${m.line}–${m.endLine}`, m.sig);
    });
    let bodyRows = Math.max(fields.length, methods.length) * PITCH;
    let width = fields.length || methods.length ? FW + CHAN + MW : 0;
    // nested types: a strip of collapsed boxes below the two columns
    let x = 0, row = bodyRows ? bodyRows + 1 : 0, rowH = 0; const WRAP = Math.max(width, 3 * (CLASS_W + 2));
    for (const fq of T.inner) {
      const I = types.get(fq); const ib = buildType(I, level + 1);
      if (x && x + CLASS_W > WRAP) { x = 0; row += CLASS_H + 2; }
      Object.assign(ib, { col: x, row, cw: CLASS_W, ch: CLASS_H });
      sub.boxes[typeId(I)] = ib; x += CLASS_W + 2; width = Math.max(width, x - 2); rowH = CLASS_H;
    }
    const rows = row + rowH || bodyRows;
    const ecw = Math.max(width + 0, 8), ech = Math.max(rows, 4);
    sub.grid.cols = ecw + 2; sub.grid.rows = ech + 2;
    const counts = `${T.kind}${T.mods.includes('abstract') ? ' (abstract)' : ''} · ${fields.length} fields · ${T.methods.filter(m => m.kind !== 'init').length} methods`;
    const sup = [...T.extends.map(x => 'extends ' + types.get(x).simple), ...T.implements.map(x => 'implements ' + types.get(x).simple), ...(T.externalSupers || []).map(x => 'extends/implements ' + shortType(x, 30))];
    const kk = key({ t: T.fqn, m: null });
    let pts = ['package: ' + T.pkg + (T.outer ? '  (nested in ' + types.get(T.outer).simple + ')' : ''), ...sup];
    const implBy = model.types.filter(x => x.implements.includes(T.fqn) || x.extends.includes(T.fqn)).map(x => x.simple);
    if (implBy.length) pts.push('implemented / extended by: ' + lim(implBy, 10).join(', '));
    const made = instTo.get(kk); if (made) pts.push('instantiated by: ' + memberLines(made, e => memberName(e.from.t, e.from.m), 10).join(', '));
    const instd = instFrom.get(kk);
    let di = docInfo(T.doc), summary; const cb = callbackInfo(T);
    if (cb) { summary = cb.summary; di = { first: '', rest: di.cut ? di.rest : [di.first, di.rest].filter(Boolean).join(' ') }; pts = [...cb.pts, ...pts.filter(p => !p.startsWith('implemented / extended by'))]; }
    else summary = summaryClass(T, di);
    desc[path] = mkDesc(T.kind, summary, di, pts, `${T.file}:${T.line}`, `${T.mods.join(' ')} ${T.kind} ${T.simple}${T.typeParams}`.trim());
    const box = { n: T.simple, s: counts, cls: clsOfType(T), col: 0, row: 0, cw: CLASS_W, ch: CLASS_H };
    if (T.kind === 'interface') box.stereo = '«interface»';
    if (Object.keys(sub.boxes).length) { box.sub = sub; box.ecw = ecw; box.ech = ech; }
    return box;
  }

  // ---------- root level: classes grouped by package ----------
  // class-level dependencies (between top-level classes) → order classes so callers sit before what they use
  const topId = fqn => topOf(fqn).fqn;
  const agg = new Map();    // "A>B" → {inst, uses}
  for (const e of E) {
    if (e.kind === 'extends' || e.kind === 'implements' || e.kind === 'overrides') continue;
    const a = topId(e.from.t), b = topId(e.to.t); if (a === b) continue;
    const k = a + '>' + b; const o = agg.get(k) || agg.set(k, { a, b, inst: 0, uses: 0 }).get(k);
    if (e.kind === 'instantiates') o.inst += e.count; else o.uses += e.count;
  }
  const outDeg = new Map(), level = new Map();
  for (const a of agg.values()) (outDeg.get(a.a) || outDeg.set(a.a, []).get(a.a)).push(a.b);
  const lv = (n, stack = new Set()) => { if (level.has(n)) return level.get(n); if (stack.has(n)) return 0; stack.add(n); let m = 0; for (const [a, bs] of outDeg) if (bs.includes(n) && a !== n) m = Math.max(m, lv(a, stack) + 1); stack.delete(n); level.set(n, m); return m; };
  topLevel.forEach(t => lv(t.fqn));

  const byPkg = new Map(); for (const t of topLevel) (byPkg.get(t.pkg) || byPkg.set(t.pkg, []).get(t.pkg)).push(t);
  const pkgs = [...byPkg.keys()].sort();
  const common = (() => { const p = pkgs.map(x => x.split('.')); let i = 0; while (p.every(x => x[i] && x[i] === p[0][i]) && i < Math.min(...p.map(x => x.length)) - 1) i++; return p[0].slice(0, i).join('.'); })();
  const root = { grid: { cols: 40, rows: 20, cell: GRID.cell, gap: GRID.gap }, boxes: {}, wires: [], zones: [], desc, flows: [] };
  const PX = CLASS_W + 5, PY = CLASS_H + 4;   // pitch between collapsed classes
  // package zones go in two columns (shorter column first), most "upstream" package (lowest dependency level) first
  const zones = pkgs.map(pkg => {
    const list = byPkg.get(pkg).sort((x, y) => (level.get(x.fqn) - level.get(y.fqn)) || x.simple.localeCompare(y.simple));
    const cols = Math.min(Math.max(1, Math.ceil(Math.sqrt(list.length * 1.1))), 5), rows = Math.ceil(list.length / cols);
    return { pkg, list, cols, rows, w: cols * PX + 1, h: rows * PY + 2, lv: Math.min(...list.map(t => level.get(t.fqn))) };
  }).sort((x, y) => x.lv - y.lv || y.list.length - x.list.length);
  const NCOL = zones.length > 1 ? 2 : 1, colX = Array(NCOL).fill(1), colY = Array(NCOL).fill(1);
  const colW = Array(NCOL).fill(0);
  zones.forEach(z => { let c = 0; for (let i = 1; i < NCOL; i++) if (colY[i] < colY[c]) c = i; z.c = c; z.y = colY[c]; colY[c] += z.h + 2; colW[c] = Math.max(colW[c], z.w); });
  for (let i = 1; i < NCOL; i++) colX[i] = colX[i - 1] + colW[i - 1] + 4;
  for (const z of zones) {
    const x0 = colX[z.c], y0 = z.y;
    z.list.forEach((t, i) => { const b = buildType(t, 0); b.col = x0 + 1 + (i % z.cols) * PX; b.row = y0 + 2 + Math.floor(i / z.cols) * PY; root.boxes[typeId(t)] = b; });
    root.zones.push({ col: x0, row: y0, cw: z.w, ch: z.h, label: z.pkg.slice(common.length).replace(/^\./, '') || z.pkg.split('.').pop(), kind: 'eks' });
  }
  root.grid.cols = colX[NCOL - 1] + colW[NCOL - 1] + 3; root.grid.rows = Math.max(...colY) + 1;

  // ---------- wires ----------
  const W = root.wires, seen = new Set();
  const addW = (from, to, props) => { if (from === to) return; const k = from + '>' + to + '|' + JSON.stringify(props); if (seen.has(k)) return; seen.add(k); W.push({ from, to, ...props }); };
  for (const e of E) {
    const f = pathOf(e.from), t = pathOf(e.to); if (f === t) continue;
    switch (e.kind) {
      case 'extends': addW(f, t, { kind: 'generalization', tag: 'inheritance' }); break;
      case 'implements': addW(f, t, { kind: 'realization', tag: 'inheritance' }); break;
      case 'overrides': addW(f, t, { kind: types.get(e.to.t).kind === 'interface' ? 'realization' : 'generalization', tag: 'inheritance' }); break;
      case 'instantiates': addW(f, t, { kind: 'create', tag: 'instantiates', style: 'f1', label: e.label === 'anonymous' ? 'new (anon)' : e.label === '::new' ? '::new' : '' }); break;
      case 'calls': addW(f, t, { tag: 'calls', style: 'blue' }); break;
      case 'refs': addW(f, t, { kind: 'dependency', tag: 'references', style: 'f2', label: e.label }); break;
      case 'writes': addW(f, t, { kind: 'directed', tag: 'writes', style: 'f3' }); break;
      case 'reads': addW(f, t, { kind: 'dependency', tag: 'reads' }); break;
      case 'injects': addW(f, t, { kind: 'directed', tag: 'injects', style: 'f2', label: '⇒ ' + e.label }); break;
    }
  }
  // collapsed overview: ONE arrow per class pair (creation wins over plain use), so the overview stays readable
  for (const a of agg.values()) {
    const f = typeId(types.get(a.a)), t = typeId(types.get(a.b));
    if (a.inst) addW(f, t, { kind: 'create', tag: 'overview', style: 'f1', label: a.uses ? `new · uses ×${a.uses}` : (a.inst > 1 ? `new ×${a.inst}` : 'new') });
    else addW(f, t, { kind: 'dependency', tag: 'overview', style: 'blue', label: `uses ×${a.uses}` });
  }
  // ---------- flows: the life of every late-set / injected field ----------
  for (const T of model.types) for (const f of T.fields) {
    const k = key({ t: T.fqn, m: f.id }); const ij = injectsTo.get(k) || [], ws = writesTo.get(k) || [];
    const late = ws.filter(e => { const m = types.get(e.from.t).methods.find(x => x.id === e.from.m); return m && m.kind === 'method'; });
    if (!ij.length || !late.length) continue;
    const nodes = new Set([pathOf({ t: T.fqn, m: f.id })]);
    for (const e of late) nodes.add(pathOf(e.from));
    for (const e of ij) { nodes.add(pathOf(e.from)); if (e.via && e.via.m) nodes.add(pathOf(e.via)); }
    for (const e of refsTo_for(ij)) nodes.add(pathOf(e.to));
    for (const e of readsTo.get(k) || []) nodes.add(pathOf(e.from));
    root.flows.push({ label: `${T.simple}.${f.name} lifecycle`, nodes: [...nodes] });
  }
  function refsTo_for(ij) { const out = []; for (const e of ij) for (const r of refsFrom.get(key(e.from)) || []) if (r.lines.some(l => e.lines.includes(l))) out.push(r); return out; }

  return { daigram: 1, title, intro: intro || `${title} — each class is an expandable box (⤢) holding its fields and methods. Legend: <span class="note">teal dashed ⇢ instantiates · blue → calls · orange → writes a field · purple ⇒ injects (dashed: passes a reference) · green dashed → reads a field · hollow triangle → extends / implements / overrides</span>`, root };
}
