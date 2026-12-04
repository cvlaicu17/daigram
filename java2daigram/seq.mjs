// seq.mjs — code model → a daigram SEQUENCE diagram, traced from one entry method (e.g. SkydioClient.start)
//
// The entry method's body is walked in source order. Every call the extractor resolved becomes a message to the
// callee's lifeline and the callee's body is walked in turn (depth-limited, each method expanded once). Around them:
//   loop [...]   for / while bodies           opt / alt [...]   if (with an [else] divider)      opt [on X]   catch blocks
//   async [later, X thread]   a method reference / lambda handed to an executor or future of a library type X:
//                             it runs later, on another thread (scheduler.execute(this::runDiscovery))
//   callbacks [X thread]      an object of ours handed to a library API that calls it back (new TelemetryListener(...)
//                             passed to HttpClient.buildAsync → its @Override methods run on the library's threads)
// Calls on fields of library types (HttpClient, WebSocket, ScheduledExecutorService …) go to an "(ext)" lifeline; a call
// through an injected callback (discovery.run() where discovery came from this::discoverInventory) goes to the method
// that was injected. Logging, plain JDK values (String, List, Atomic*) and exceptions are left out.

import { buildRoot } from './build.mjs';
const GRID = { cell: 50, gap: 5 };
const LW = 4;                       // lifeline width in cells
const field = (n, f) => n.childForFieldName(f);
const kids = n => (n ? n.namedChildren : []);
const line = n => n.startPosition.row + 1;
const squash = s => s.replace(/\s+/g, ' ').trim();
const PLAIN = /^(String|Object|Integer|Long|Double|Float|Boolean|Short|Byte|Character|Number|StringBuilder|StringBuffer|BigDecimal|BigInteger|List|Map|Set|Collection|Optional|Duration|Instant|LocalDate|LocalDateTime|OffsetDateTime|ZonedDateTime|UUID|URI|URL|Path|Logger|Pattern|Class|Void|Iterable|Supplier|Consumer|Function|Runnable|Callable|Predicate|BiConsumer|BiFunction|Atomic\w+|Concurrent\w*Map|\w*List|\w*Set|\w*Map|\w*Queue|byte|int|long|double|float|boolean|char|short|var)$/;
const ASYNC = /^(execute|submit|schedule\w*|runAsync|supplyAsync|then\w*|whenComplete\w*|handle\w*|exceptionally|buildAsync|sendAsync|addListener)$/;
const FUNCTIONAL = /^(Runnable|Supplier|Consumer|BiConsumer|Function|BiFunction|Callable|Predicate)\b/;
const SAM = /^(run|get|accept|apply|test|call)$/;
const LOGGER = /^(log|logger|LOG|LOGGER)$/;

export function emitSequence(model, { entry, depth = 4, title } = {}) {
  const types = new Map(model.types.map(t => [t.fqn, t]));
  const [cn, mn] = String(entry || '').split(/[.#]/);
  const T0 = model.types.find(t => t.simple === cn), M0 = T0 && T0.methods.find(m => m.name === (mn || '') && m.body);
  if (!M0) throw new Error(`--seq: no method ${entry} with a body (use Class.method)`);
  const key = (t, m) => t + '#' + (m || '');
  const out = new Map(); for (const e of model.edges) { const k = key(e.from.t, e.from.m); (out.get(k) || out.set(k, []).get(k)).push(e); }
  const methodById = (t, id) => types.get(t)?.methods.find(m => m.id === id);
  const scanned = new Set(model.types.map(t => t.simple));
  const fieldIn = (T, name) => { for (let X = T; X; X = X.outer ? types.get(X.outer) : null) { const f = X.fields.find(f => f.name === name); if (f) return { T: X, f }; } return null; };
  const methodIn = (T, name) => { for (let X = T; X; X = X.outer ? types.get(X.outer) : null) { const m = X.methods.find(m => m.kind === 'method' && m.name === name && m.body); if (m) return { T: X, m }; } return null; };
  const extOf = f => { const n = f.type.replace(/<.*>/, '').split('.').pop(); return !PLAIN.test(n) && !scanned.has(n) && /^[A-Z]\w/.test(n) ? n : null; };
  const argText = a => a.type === 'lambda_expression' ? squash(field(a, 'parameters')?.text || '()') + ' -> …' : squash(a.text);
  const callLabel = (nm, args) => `${nm}(${args.map(argText).join(', ')})`;

  // ---------- lifelines ----------
  const lifelines = new Map();   // name → { id, n, ext, T }
  const L = (name, info = {}) => {
    if (!lifelines.has(name)) lifelines.set(name, { id: name.replace(/\W+/g, '_').replace(/_+$/, ''), n: name, ...info });
    return name;
  };
  const extL = n => L(n + ' (ext)', { ext: n });

  // ---------- trace: items are messages { from, to, label, kind, tag, sub } and frames { label, items, alt } ----------
  const expanded = new Set();
  function expandInto(C, cm, msg, d, stack) {
    const k = key(C.fqn, cm.id);
    if (!cm.body || C.kind === 'interface') return;   // an interface method is a hook: what runs is someone else's code
    if (stack.includes(k)) { msg.label += '  ↻ again'; return; }
    if (d >= depth) { msg.label += '  …'; return; }
    if (expanded.has(k)) { msg.label += '  (see above)'; return; }
    expanded.add(k);
    msg.sub = walkMember(C, cm, d + 1, [...stack, k]);
  }

  function walkMember(T, m, d, stack) {
    const E = out.get(key(T.fqn, m.id)) || [], me = L(T.simple, { T });
    const locals = new Map();
    const collect = n => { const s = []; if (n) walk(n, s); return s; };
    const cond = c => squash(c.text.replace(/^\((.*)\)$/s, '$1'));

    function walk(n, sink) {
      switch (n.type) {
        case 'local_variable_declaration':
          for (const dcl of kids(n).filter(x => x.type === 'variable_declarator')) { const v = field(dcl, 'value'); locals.set(field(dcl, 'name').text, v || null); if (v) walk(v, sink); }
          return;
        case 'enhanced_for_statement': { walk(field(n, 'value'), sink); const it = collect(field(n, 'body'));
          if (it.length) sink.push({ label: `loop [for each ${field(n, 'name').text} in ${squash(field(n, 'value').text)}]`, items: it }); return; }
        case 'for_statement': case 'while_statement': case 'do_statement': { const c = field(n, 'condition'); const it = collect(field(n, 'body'));
          if (it.length) sink.push({ label: `loop [${n.type === 'for_statement' ? 'for' : 'while'} ${c ? cond(c) : ''}]`.replace(' ]', ']'), items: it }); return; }
        case 'if_statement': {
          const c = field(n, 'condition'); walk(c, sink);
          const a = collect(field(n, 'consequence')), b = collect(field(n, 'alternative'));
          if (a.length && b.length) sink.push({ label: `alt [${cond(c)}]`, items: a, alt: { label: '[else]', items: b } });
          else if (a.length) sink.push({ label: `opt [${cond(c)}]`, items: a });
          else if (b.length) sink.push({ label: `opt [not: ${cond(c)}]`, items: b });
          return; }
        case 'try_statement': case 'try_with_resources_statement':
          for (const c of kids(n)) {
            if (c.type === 'catch_clause') { const it = collect(field(c, 'body')); const ty = kids(c).find(x => x.type === 'catch_formal_parameter');
              if (it.length) sink.push({ label: `opt [on ${squash((ty && kids(ty).find(x => x.type === 'catch_type')?.text) || 'error')}]`, items: it }); }
            else walk(c, sink);
          }
          return;
        case 'method_invocation': invocation(n, sink); return;
        case 'object_creation_expression': creation(n, sink); return;
        case 'class_body': return;          // anonymous class: its methods run when someone calls them
        default: for (const c of kids(n)) walk(c, sink);
      }
    }

    const rootIdent = o => { while (o && o.type === 'method_invocation') o = field(o, 'object');
      if (!o) return null; if (o.type === 'identifier') return o.text; if (o.type === 'field_access' && field(o, 'object').type === 'this') return field(o, 'field').text; return null; };
    // the method(s) a callback field was given:  field.run()   or   local = holderField.get(); local.run()
    function injected(o, nm) {
      if (!SAM.test(nm) || !o || o.type !== 'identifier') return [];
      let fh = null;
      if (locals.has(o.text)) { const v = locals.get(o.text); const r = v && v.type === 'method_invocation' && field(v, 'name').text === 'get' ? field(v, 'object') : null;
        if (r && r.type === 'identifier' && !locals.has(r.text)) { fh = fieldIn(T, r.text); if (fh && !/^Atomic/.test(fh.f.type)) fh = null; } }
      else { fh = fieldIn(T, o.text); if (fh && !FUNCTIONAL.test(fh.f.type)) fh = null; }
      if (!fh) return [];
      const res = [];
      for (const inj of model.edges.filter(e => e.kind === 'injects' && e.to.t === fh.T.fqn && e.to.m === fh.f.id))
        for (const r of out.get(key(inj.from.t, inj.from.m)) || []) if (r.kind === 'refs' && r.label === inj.label) { const C = types.get(r.to.t), cm = methodById(r.to.t, r.to.m); if (C && cm) res.push({ C, cm, via: inj.label }); }
      return res;
    }

    function invocation(n, sink) {
      const o = field(n, 'object'), nm = field(n, 'name').text, args = kids(field(n, 'arguments')), ln = line(n);
      if (o && o.type === 'identifier' && LOGGER.test(o.text)) return;
      if (o) walk(o, sink);                                           // the receiver chain runs first
      const callE = E.find(e => e.kind === 'calls' && e.lines.includes(ln) && methodById(e.to.t, e.to.m)?.name === nm);
      let ext = null;
      if (!callE) { const r = rootIdent(o); const fh = r && !locals.has(r) ? fieldIn(T, r) : null; if (fh) ext = extOf(fh.f); }
      const cbs = !callE && !ext ? injected(o, nm) : [];
      const isAsync = !!ext && ASYNC.test(nm), later = [], after = [];
      for (const a of args) {
        if (isAsync && (a.type === 'lambda_expression' || a.type === 'method_reference')) later.push(a);
        else if (a.type === 'lambda_expression') after.push(a);
        else if (a.type !== 'method_reference') walk(a, sink);
      }
      const label = callLabel(nm, args);
      if (callE) {
        const C = types.get(callE.to.t), cm = methodById(callE.to.t, callE.to.m);
        const msg = { from: me, to: L(C.simple, { T: C }), label, kind: 'sync', tag: 'calls' }; sink.push(msg); expandInto(C, cm, msg, d, stack);
      } else if (ext) sink.push({ from: me, to: extL(ext), label, kind: isAsync ? 'async' : 'sync', tag: 'library calls' });
      else for (const { C, cm, via } of cbs) {
        const msg = { from: me, to: L(C.simple, { T: C }), label: `${o.text}.${nm}() ⇒ ${cm.name}()  [${via}]`, kind: 'sync', tag: 'calls' }; sink.push(msg); expandInto(C, cm, msg, d, stack);
      }
      for (const a of after) walk(field(a, 'body'), sink);
      // what runs later, on the library's thread (executor task, future callback)
      for (const a of later) {
        const inner = [], X = extL(ext);
        if (a.type === 'method_reference') { const nmR = a.children[a.children.length - 1].text, tgt = methodIn(T, nmR);
          if (tgt) { const msg = { from: X, to: L(tgt.T.simple, { T: tgt.T }), label: `${nmR}()`, kind: 'async', tag: 'async (other thread)' }; inner.push(msg); expandInto(tgt.T, tgt.m, msg, d, stack); } }
        else { const sub = collect(field(a, 'body')); if (sub.length) inner.push({ from: X, to: me, label: `callback ${argText(a)}`, kind: 'async', tag: 'async (other thread)' }, ...sub); }
        if (inner.length) sink.push({ label: `async [later, on a ${ext} thread]`, items: inner });
      }
      // an object of ours handed to a library API is called back by it (WebSocket.Listener, …)
      if (ext) for (const a of args) if (a.type === 'object_creation_expression') {
        const X = model.types.find(t => t.simple === (field(a, 'type')?.text || '').replace(/<.*>/, '').split('.').pop());
        if (!X || !(X.externalSupers || []).length) continue;
        const inner = [];
        for (const cm of X.methods.filter(mm => mm.kind === 'method' && mm.body && (mm.ann || []).includes('Override'))) {
          const msg = { from: extL(ext), to: L(X.simple, { T: X }), label: `${cm.name}(${cm.params.map(p => p.name).join(', ')})`, kind: 'async', tag: 'callbacks' };
          inner.push(msg); expandInto(X, cm, msg, d, stack);
        }
        if (inner.length) sink.push({ label: `callbacks [${X.externalSupers[0]}, on ${ext} threads]`, items: inner });
      }
    }

    function creation(n, sink) {
      const tn = (field(n, 'type')?.text || '').replace(/<.*>/, '').split('.').pop(), args = kids(field(n, 'arguments'));
      for (const a of args) if (a.type !== 'lambda_expression' && a.type !== 'method_reference') walk(a, sink);
      const e = E.find(x => x.kind === 'instantiates' && x.lines.includes(line(n)) && types.get(x.to.t)?.simple === tn);
      if (!e || /Exception$|Error$/.test(tn)) return;
      const C = types.get(e.to.t), msg = { from: me, to: L(C.simple, { T: C }), label: `new ${tn}(${args.map(argText).join(', ')})`, kind: 'create', tag: 'creates' };
      sink.push(msg);
      const ctor = C.methods.find(x => x.kind === 'ctor' && x.params.length === args.length);
      if (ctor) expandInto(C, ctor, msg, d, stack);
    }

    return collect(m.body);
  }

  const startL = L(T0.simple, { T: T0 });
  expanded.add(key(T0.fqn, M0.id));
  const trace = walkMember(T0, M0, 0, [key(T0.fqn, M0.id)]);
  const entryMsg = { from: '__caller', to: startL, label: callLabel(M0.name, M0.params.map(p => ({ type: 'identifier', text: p.name }))), kind: 'sync', tag: 'calls', sub: trace };

  // ---------- layout ----------
  const names = ['__caller', ...lifelines.keys()];
  const allMsgs = []; (function flat(items) { for (const it of items) { if (it.items) { flat(it.items); if (it.alt) flat(it.alt.items); } else { allMsgs.push(it); if (it.sub) flat(it.sub); } } })([entryMsg]);
  const TOP = 1, R0 = TOP + 2;   // lifeline boxes start at TOP (head = one row); first message two rows lower
  let row = R0; const wires = [], frames = [], acts = new Map(), open = [];
  const addAct = (nm, a, b) => { if (nm === '__caller') return; (acts.get(nm) || acts.set(nm, []).get(nm)).push([a, b]); };
  function place(items) {
    for (const it of items) {
      if (!it.items) {
        const r = row; wires.push({ from: lifelines.get(it.to) && it.from === '__caller' ? 'caller' : idOf(it.from), to: idOf(it.to), kind: it.kind, tag: it.tag, label: it.label, row: r });
        row += it.from === it.to ? 2 : 1;
        if (it.sub && it.sub.length) { place(it.sub); addAct(it.to, r, row - 1); } else addAct(it.to, r, it.from === it.to ? r + 1 : r);
        continue;
      }
      const f = { label: it.label, top: row, msgs: [wires.length], parent: open[open.length - 1] ?? null }; frames.push(f); open.push(frames.length - 1); row += 1;
      place(it.items);
      if (it.alt) { f.divider = row - f.top; f.dlabel = it.alt.label; place(it.alt.items); }
      f.msgs.push(wires.length); f.bottom = row; row += 1; open.pop();
    }
  }
  const idOf = nm => nm === '__caller' ? 'caller' : lifelines.get(nm).id;
  place([entryMsg]);
  const end = row;
  const nameOfId = new Map(names.map(nm => [idOf(nm), nm]));
  // columns: each gap between neighbouring lifelines is as wide as the labels that cross it need (9.5 px labels ≈ 5.6 px / char)
  const idx = new Map(names.map((nm, i) => [idOf(nm), i])), need = w => Math.ceil((w.label.length * 5.6 + 24) / GRID.cell);
  const gap = names.map(() => 3);
  for (const w of [...wires].sort((a, b) => Math.abs(idx.get(a.to) - idx.get(a.from)) - Math.abs(idx.get(b.to) - idx.get(b.from)))) {
    const i = idx.get(w.from), j = idx.get(w.to);
    if (i === j) { gap[i] = Math.max(gap[i], need(w) + 1); continue; }   // a self-message's label sits right of its lifeline
    const lo = Math.min(i, j), hi = Math.max(i, j), have = gap.slice(lo, hi).reduce((a, b) => a + b, 0) + (hi - lo - 1) * LW;
    if (have < need(w)) gap[hi - 1] += need(w) - have;
  }
  const colOf = new Map(); { let c = 0; names.forEach((nm, i) => { colOf.set(nm, c); c += LW + gap[i]; }); }
  // frames: around the lifelines their messages touch; a frame grows only as far as a frame nested in it needs
  for (const f of frames) {
    const ws = wires.slice(f.msgs[0], f.msgs[1]), span = ws.flatMap(w => [w.from, w.to]).map(id => colOf.get(nameOfId.get(id)));
    const selfRight = Math.max(-1e9, ...ws.filter(w => w.from === w.to).map(w => colOf.get(nameOfId.get(w.from)) + LW + need(w)));
    f.left = Math.min(...span) - 1; f.right = Math.max(Math.max(...span) + LW + 1, selfRight);
  }
  for (let i = frames.length - 1; i >= 0; i--) { const f = frames[i], P = f.parent === null ? null : frames[f.parent]; if (P) { P.left = Math.min(P.left, f.left - 1); P.right = Math.max(P.right, f.right + 1); } }
  const shift = 2 - Math.min(0, ...frames.map(f => f.left));
  for (const nm of names) colOf.set(nm, colOf.get(nm) + shift);
  for (const f of frames) { f.left += shift; f.right += shift; }

  const boxes = {}, desc = {};
  for (const nm of names) {
    const info = lifelines.get(nm) || { n: 'caller' }, id = idOf(nm);
    const merged = (acts.get(nm) || []).sort((a, b) => a[0] - b[0]).reduce((o, [a, b]) => { const l = o[o.length - 1]; if (l && a <= l[1] + 1) l[1] = Math.max(l[1], b); else o.push([a, b]); return o; }, []);
    const T = info.T;
    boxes[id] = { n: nm === '__caller' ? 'caller' : (info.ext || nm), s: '', cls: info.ext ? 'yellow' : nm === '__caller' ? '' : T && T.kind === 'interface' ? 'violet' : 'blue',
      kind: 'lifeline', col: colOf.get(nm), row: TOP, cw: LW, ch: end - TOP + 1, acts: merged.map(([a, b]) => [a - TOP, b - TOP]) };
    if (T && T.kind === 'interface') boxes[id].stereo = '«interface»';
    if (info.ext) boxes[id].stereo = '«library»';
    const doc = T ? ((T.doc || '').split(/\s@\w+/)[0].trim().match(/^(.+?[.!?])(\s|$)/) || [, (T.doc || '').trim()])[1] : '';
    desc[id] = { cat: info.ext ? 'library object' : nm === '__caller' ? 'caller' : T.kind, d: html(info.ext ? `${info.ext}: a library type outside the scanned code, held in a field.` : nm === '__caller' ? `Whoever calls ${T0.simple}.${M0.name}().` : (doc || `${T.simple}.`)),
      pts: T ? [html(`defined at: ${T.file}:${T.line}`)] : [] };
  }
  const lastCol = colOf.get(names[names.length - 1]) + LW + gap[names.length - 1];
  const zones = [{ col: 0, row: 0, cw: Math.max(lastCol, ...frames.map(f => f.right)) + 1, ch: end + 1, label: `sd ${T0.simple}.${M0.name}()`, kind: 'frame' }];
  for (const f of frames) {
    const z = { col: f.left, row: f.top, cw: f.right - f.left, ch: f.bottom - f.top + 1, label: f.label, kind: 'frame' };
    if (f.divider) z.dividers = [[f.divider, f.dlabel]];
    zones.push(z);
  }
  const root = { grid: { cols: zones[0].cw + 1, rows: end + 2, cell: GRID.cell, gap: GRID.gap }, boxes, wires, zones, desc, flows: [] };
  return {
    daigram: 1, title: title || `${T0.simple}.${M0.name}() — sequence`,
    intro: `What happens when <b>${T0.simple}.${M0.name}()</b> runs, traced from the code (calls up to ${depth} levels deep, each method drawn once; ↻ = calls itself again, (see above) = already drawn, … = deeper than the limit). ` +
      `<span class="note">solid → call · open arrow = runs on another thread · «create» = new object · <b>async</b> frames run later on a library thread (executor, future) · <b>callbacks</b> frames: a library calls our object back · yellow «library» lifelines are outside the scanned code</span>`,
    root: buildRoot(root),   // `root` is the layout tree: build.mjs replays it as commands through the engine
  };
}
const html = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
