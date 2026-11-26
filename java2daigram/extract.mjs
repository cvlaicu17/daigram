// extract.mjs — Java sources → a plain "code model": types, members and the edges between them.
//
// Edge kinds (the rules agreed with the user):
//   instantiates  a constructor / method / field initializer contains `new X(...)`  (or X::new)   → class X
//   writes        a member assigns a field (`f = …`, `this.f = …`, `f++`, `atomicF.set(…)`)       → field
//   reads         a member uses a field                                                            → field
//   calls         a member calls a method                                                          → method
//   refs          a member passes a method reference `this::m` / `obj::m` / `T::m`                 → method
//   injects       a call/constructor whose parameter ends up stored in a field gets a collaborator
//                 or callback as that argument (setter / late / constructor injection)             → field
//   extends / implements   class level
//
// No framework wiring and no reflection (decided for later). Needs: web-tree-sitter 0.22.x + tree-sitter-wasms.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Parser from 'web-tree-sitter';

const here = path.dirname(fileURLToPath(import.meta.url));
const ATOMIC_WRITE = new Set(['set', 'lazySet', 'setPlain', 'setRelease', 'setOpaque', 'compareAndSet', 'weakCompareAndSet', 'getAndSet',
  'updateAndGet', 'getAndUpdate', 'accumulateAndGet', 'getAndAccumulate', 'incrementAndGet', 'getAndIncrement', 'decrementAndGet',
  'getAndDecrement', 'addAndGet', 'getAndAdd']);
const TYPE_DECLS = new Set(['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration']);

let LANG = null;
async function parser() {
  if (!LANG) {
    await Parser.init();
    LANG = await Parser.Language.load(path.join(here, 'node_modules/tree-sitter-wasms/out/tree-sitter-java.wasm'));
  }
  const p = new Parser(); p.setLanguage(LANG); return p;
}

// ---------- small tree helpers ----------
const kids = n => n.namedChildren;
const field = (n, f) => n.childForFieldName(f);
const line = n => n.startPosition.row + 1;
function modsOf(n) {
  const m = kids(n).find(c => c.type === 'modifiers'); const out = [], ann = [];
  if (m) for (const c of m.children) {
    if (c.type === 'marker_annotation' || c.type === 'annotation') ann.push(field(c, 'name')?.text ?? c.text);
    else if (c.isNamed === false || /^[a-z]+$/.test(c.type)) out.push(c.type);
  }
  return { mods: out, ann };
}
function docOf(n) {
  let p = n.previousSibling;
  while (p && p.type === 'line_comment') p = p.previousSibling;
  if (p && p.type === 'block_comment' && p.text.startsWith('/**')) {
    const t = p.text.replace(/^\/\*\*+|\*+\/$/g, '').split('\n').map(l => l.replace(/^\s*\*\s?/, '')).join(' ')
      .replace(/\{@(?:link|code|linkplain)\s+([^}]*)\}/g, (_, x) => x.replace(/^#/, '').replace(/#/g, '.')).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    return t;
  }
  return '';
}
const cleanType = s => (s || '').replace(/@\w+(\([^)]*\))?\s*/g, '').replace(/\s+/g, ' ').trim();
function baseTypeName(n) {
  if (!n) return null;
  switch (n.type) {
    case 'type_identifier': case 'scoped_type_identifier': return n.text;
    case 'generic_type': return baseTypeName(kids(n)[0]);
    case 'array_type': return baseTypeName(field(n, 'element'));
    case 'annotated_type': return baseTypeName(kids(n).filter(c => !/annotation/.test(c.type)).pop());
    default: return null;   // primitives, void, var, …
  }
}
const isNullLit = n => n && n.type === 'null_literal';

// ---------- pass 1: declarations ----------
function collectFile(root, file, rel, types) {
  const pkgNode = kids(root).find(c => c.type === 'package_declaration');
  const pkg = pkgNode ? kids(pkgNode).find(c => c.type === 'scoped_identifier' || c.type === 'identifier').text : '';
  const imports = new Map(), wild = [];
  for (const c of kids(root)) if (c.type === 'import_declaration') {
    const q = kids(c).find(x => x.type === 'scoped_identifier' || x.type === 'identifier'); if (!q) continue;
    const isWild = c.children.some(x => x.type === 'asterisk'); const isStatic = c.children.some(x => x.type === 'static');
    if (isStatic) continue;
    if (isWild) wild.push(q.text); else imports.set(q.text.split('.').pop(), q.text);
  }
  const file_ = { file, rel, pkg, imports, wild };
  for (const c of kids(root)) if (TYPE_DECLS.has(c.type)) declType(c, file_, null, types);
}

function declType(n, F, outer, types) {
  const simple = field(n, 'name').text;
  const fqn = outer ? outer.fqn + '.' + simple : (F.pkg ? F.pkg + '.' + simple : simple);
  const kind = { class_declaration: 'class', interface_declaration: 'interface', enum_declaration: 'enum', record_declaration: 'record', annotation_type_declaration: 'annotation' }[n.type];
  const { mods, ann } = modsOf(n);
  const T = {
    fqn, simple, pkg: F.pkg, kind, outer: outer ? outer.fqn : null, file: F.rel, line: line(n), endLine: n.endPosition.row + 1,
    mods, ann, doc: docOf(n), extendsRaw: [], implementsRaw: [], fields: [], methods: [], inner: [], _F: F, _node: n,
    typeParams: field(n, 'type_parameters')?.text ?? '',
  };
  const sup = field(n, 'superclass'); if (sup) T.extendsRaw.push(kids(sup)[0]);
  const ifs = field(n, 'interfaces');
  if (ifs) for (const x of kids(ifs).flatMap(c => c.type === 'type_list' ? kids(c) : [c])) (kind === 'interface' ? T.extendsRaw : T.implementsRaw).push(x);
  for (const c of kids(n)) if (c.type === 'extends_interfaces') for (const x of kids(c).flatMap(y => y.type === 'type_list' ? kids(y) : [y])) T.extendsRaw.push(x);
  types.set(fqn, T);
  if (outer) outer.inner.push(fqn);

  // record components → private final fields
  if (kind === 'record') {
    const ps = field(n, 'parameters');
    if (ps) for (const p of kids(ps)) if (p.type === 'formal_parameter') {
      T.fields.push({ name: field(p, 'name').text, typeNode: field(p, 'type'), type: cleanType(field(p, 'type').text), mods: ['private', 'final'], ann: [],
        line: line(p), doc: '', init: { kind: 'none' }, component: true, text: cleanType(p.text) });
    }
    T.components = T.fields.map(f => f.name);
  }
  let body = field(n, 'body');
  if (!body) return T;
  if (kind === 'enum') {
    for (const c of kids(body)) if (c.type === 'enum_constant') {
      T.fields.push({ name: field(c, 'name').text, typeNode: null, type: simple, mods: ['public', 'static', 'final'], ann: [], line: line(c), doc: docOf(c),
        init: { kind: 'value', node: c }, enumConst: true, text: c.text.length > 90 ? field(c, 'name').text : c.text });
    }
    const decls = kids(body).find(c => c.type === 'enum_body_declarations'); if (decls) body = decls;
  }
  for (const c of kids(body)) {
    if (TYPE_DECLS.has(c.type)) { declType(c, F, T, types); continue; }
    if (c.type === 'field_declaration') {
      const { mods: m, ann: a } = modsOf(c);
      const mm = kind === 'interface' || kind === 'annotation' ? [...new Set([...m, 'public', 'static', 'final'])] : m;
      const tn = field(c, 'type');
      for (const d of kids(c).filter(x => x.type === 'variable_declarator')) {
        const v = field(d, 'value');
        T.fields.push({ name: field(d, 'name').text, typeNode: tn, type: cleanType(tn.text), mods: mm, ann: a, line: line(c), doc: docOf(c),
          init: v ? { kind: initKind(v), node: v } : { kind: 'none' }, text: cleanType(c.text.replace(/\s+/g, ' ')).replace(/;$/, '') });
      }
    } else if (c.type === 'method_declaration' || c.type === 'constructor_declaration' || c.type === 'compact_constructor_declaration') {
      const { mods: m, ann: a } = modsOf(c);
      const isCtor = c.type !== 'method_declaration';
      const ps = field(c, 'parameters');
      const params = ps ? kids(ps).filter(p => p.type === 'formal_parameter' || p.type === 'spread_parameter').map(p => {
        if (p.type === 'spread_parameter') { const dn = kids(p).find(x => x.type === 'variable_declarator'); return { name: field(dn, 'name').text, typeNode: kids(p)[0], type: cleanType(kids(p)[0].text) + '...', varargs: true }; }
        return { name: field(p, 'name').text, typeNode: field(p, 'type'), type: cleanType(field(p, 'type').text) };
      }) : (c.type === 'compact_constructor_declaration' ? (T.fields.filter(f => f.component).map(f => ({ name: f.name, typeNode: f.typeNode, type: f.type }))) : []);
      const rt = isCtor ? null : field(c, 'type');
      const bodyN = field(c, 'body');
      const mm = (kind === 'interface' || kind === 'annotation') && !m.includes('private') ? [...new Set([...m, 'public'])] : m;
      T.methods.push({
        name: isCtor ? simple : field(c, 'name').text, kind: isCtor ? 'ctor' : 'method', params, returnTypeNode: rt, returnType: rt ? cleanType(rt.text) : '',
        mods: mm, ann: a, line: line(c), endLine: c.endPosition.row + 1, doc: docOf(c), abstract: !bodyN, body: bodyN, node: c,
        sig: cleanType((isCtor ? '' : (rt.text + ' ')) + field(c, 'name').text + '(' + params.map(p => p.type + ' ' + p.name).join(', ') + ')'),
      });
    } else if (c.type === 'static_initializer' || (c.type === 'block')) {
      T.methods.push({ name: c.type === 'block' ? '{ init }' : 'static { }', kind: 'init', params: [], returnType: '', mods: c.type === 'block' ? [] : ['static'], ann: [], line: line(c),
        endLine: c.endPosition.row + 1, doc: '', abstract: false, body: c.type === 'block' ? c : kids(c).find(x => x.type === 'block'), node: c, sig: c.type === 'block' ? '{ … }' : 'static { … }' });
    }
  }
  return T;
}
function initKind(v) {
  if (isNullLit(v)) return 'empty';
  if (v.type === 'object_creation_expression') {
    const tn = baseTypeName(field(v, 'type')) || '';
    if (/^Atomic/.test(tn)) { const a = field(v, 'arguments'); const args = a ? kids(a) : []; if (args.length === 0 || (args.length === 1 && (isNullLit(args[0]) || args[0].text === 'false' || args[0].text === '0'))) return 'empty'; }
  }
  return 'value';
}

// ---------- name resolution ----------
function makeResolver(types) {
  const bySimple = new Map();
  for (const T of types.values()) { (bySimple.get(T.simple) || bySimple.set(T.simple, []).get(T.simple)).push(T); }
  function resolveTypeName(text, T) {
    if (!text) return null;
    text = text.replace(/<.*>/g, '').replace(/@\w+\s*/g, '').trim();
    const parts = text.split('.'); const first = parts[0];
    const F = T._F; let base = null;
    // nested types / the type itself, innermost outward (and their supertypes' nested types)
    for (let X = T; X && !base; X = X.outer ? types.get(X.outer) : null) {
      if (X.simple === first) { base = X.fqn; break; }
      const nested = X.fqn + '.' + first; if (types.has(nested)) { base = nested; break; }
      for (const s of superTypes(X)) { const n2 = s.fqn + '.' + first; if (types.has(n2)) { base = n2; break; } }
    }
    if (!base && F.imports.has(first)) base = F.imports.get(first);
    if (!base && types.has((F.pkg ? F.pkg + '.' : '') + first)) base = (F.pkg ? F.pkg + '.' : '') + first;
    if (!base) for (const w of F.wild) if (types.has(w + '.' + first)) { base = w + '.' + first; break; }
    if (!base && types.has(text)) return text;
    if (!base) { const c = bySimple.get(first); if (c && c.length === 1 && parts.length === 1) base = c[0].fqn; }
    if (!base) return null;
    let cur = base;
    for (const p of parts.slice(1)) { if (types.has(cur + '.' + p)) cur = cur + '.' + p; else return types.has(cur) && parts.length === 1 ? cur : null; }
    return types.has(cur) ? cur : null;
  }
  const superCache = new Map();
  function superTypes(T) {
    if (superCache.has(T.fqn)) return superCache.get(T.fqn);
    superCache.set(T.fqn, []);   // cycle guard
    const out = [];
    for (const n of [...T.extendsRaw, ...T.implementsRaw]) { const f = resolveTypeName(baseTypeName(n) || n.text, T); if (f && types.has(f)) out.push(types.get(f)); }
    superCache.set(T.fqn, out); return out;
  }
  const typeFromNode = (node, T) => { const b = baseTypeName(node); return b ? resolveTypeName(b, T) : null; };
  return { resolveTypeName, superTypes, typeFromNode };
}

// ---------- pass 2: member bodies ----------
export async function extractJava(rootDirs, { exclude = /(^|\/)(test|target|node_modules)\//, label = '' } = {}) {
  const p = await parser();
  const files = [];
  const walk = (d, base) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const full = path.join(d, e.name);
    if (e.isDirectory()) walk(full, base); else if (e.name.endsWith('.java') && !exclude.test(path.relative(base, full).replace(/\\/g, '/'))) files.push([full, path.relative(base, full)]);
  } };
  for (const r of [].concat(rootDirs)) walk(r, r);
  files.sort((a, b) => a[1].localeCompare(b[1]));

  const types = new Map(); let model_warn = null;
  for (const [full, rel] of files) {
    const tree = p.parse(fs.readFileSync(full, 'utf8'));
    if (tree.rootNode.hasError) (model_warn ||= []).push(rel);
    collectFile(tree.rootNode, full, rel, types);
  }
  const R = makeResolver(types);

  // member ids (stable, unique within a type)
  for (const T of types.values()) {
    const seen = new Map();
    for (const f of T.fields) f.id = 'f_' + f.name;
    const byName = new Map(); for (const m of T.methods) (byName.get(m.name) || byName.set(m.name, []).get(m.name)).push(m);
    for (const m of T.methods) {
      const base = m.kind === 'init' ? (m.mods.includes('static') ? 'm_static_init' : 'm_init') : m.kind === 'ctor' ? 'm_new' : 'm_' + m.name;
      const group = byName.get(m.name);
      let id = group.length > 1 || m.kind === 'ctor' && group.length > 1 ? base + '_' + m.params.length : base;
      while (seen.has(id)) id += 'x';
      seen.set(id, 1); m.id = id;
    }
    for (const m of T.methods) m.paramTypes = m.params.map(q => R.typeFromNode(q.typeNode, T));   // resolved parameter types (for "where does outside code plug in?")
    T.extends = [...new Set(T.extendsRaw.map(n => R.typeFromNode(n, T)).filter(Boolean))];
    T.implements = [...new Set(T.implementsRaw.map(n => R.typeFromNode(n, T)).filter(Boolean))];
    T.externalSupers = [...T.extendsRaw, ...T.implementsRaw].filter(n => !R.typeFromNode(n, T)).map(n => cleanType(n.text));
  }

  // lookups ---------------------------------------------------------
  const fieldIn = (T, name, seen = new Set()) => {   // own, inherited, then lexically enclosing types
    if (seen.has(T.fqn)) return null; seen.add(T.fqn);
    const f = T.fields.find(x => x.name === name); if (f) return { T, f };
    for (const s of R.superTypes(T)) { const r = fieldIn(s, name, seen); if (r) return r; }
    if (T.outer) return fieldIn(types.get(T.outer), name, seen);
    return null;
  };
  const methodsIn = (T, name, argc, seen = new Set(), lexical = true) => {
    if (seen.has(T.fqn)) return null; seen.add(T.fqn);
    const cands = T.methods.filter(m => m.kind === 'method' && m.name === name);
    if (cands.length) return { T, m: cands.find(m => m.params.length === argc) || cands.find(m => m.params.some(q => q.varargs)) || cands[0] };
    for (const s of R.superTypes(T)) { const r = methodsIn(s, name, argc, seen, false); if (r) return r; }
    if (lexical && T.outer) return methodsIn(types.get(T.outer), name, argc, seen);
    return null;
  };
  const ctorIn = (T, argc) => {
    const cs = T.methods.filter(m => m.kind === 'ctor' && m.params.length === argc);
    if (cs.length) return cs[0];
    if (T.kind === 'record' && T.components && T.components.length === argc && !T.methods.some(m => m.kind === 'ctor' && m.params.length === argc)) return { implicitRecord: true };
    return null;
  };

  const edges = new Map();
  const addEdge = (kind, from, to, label, ln, extra = {}) => {
    const key = [kind, from.t, from.m || '', to.t, to.m || '', label || ''].join('|');
    let e = edges.get(key);
    if (!e) edges.set(key, e = { kind, from, to, label: label || '', lines: [], count: 0, ...extra });
    e.count++; if (ln && !e.lines.includes(ln)) e.lines.push(ln);
  };
  const flows = [];   // injection candidates are resolved in a second step, once every member's param→field flows are known

  // ----- body scan -----
  function scanMember(T, member, bodyNode, isFieldInit = false, fieldDecl = null) {
    const FROM = fieldDecl ? { t: T.fqn, m: fieldDecl.id } : { t: T.fqn, m: member.id };
    const localsT = new Map();   // local name → type node | null
    const paramIdx = new Map((member?.params || []).map((q, i) => [q.name, i]));
    for (const q of member?.params || []) localsT.set(q.name, { node: q.typeNode });
    const pre = n => {
      switch (n.type) {
        case 'local_variable_declaration': {
          const tn = field(n, 'type');
          for (const d of kids(n).filter(x => x.type === 'variable_declarator')) {
            const nm = field(d, 'name').text; let t = tn && tn.text !== 'var' ? { node: tn } : null;
            const v = field(d, 'value'); if (!t && v) t = { expr: v };
            localsT.set(nm, t);
          } break; }
        case 'formal_parameter': case 'catch_formal_parameter': case 'resource': { const nm = field(n, 'name'); if (nm && nm.type === 'identifier') localsT.set(nm.text, field(n, 'type') ? { node: field(n, 'type') } : null); break; }
        case 'enhanced_for_statement': { const nm = field(n, 'name'); if (nm) localsT.set(nm.text, field(n, 'type') && field(n, 'type').text !== 'var' ? { node: field(n, 'type') } : null); break; }
        case 'lambda_expression': { const ps = field(n, 'parameters'); if (ps) { if (ps.type === 'identifier') localsT.set(ps.text, null); else for (const q of kids(ps)) { const nm = q.type === 'identifier' ? q : field(q, 'name'); if (nm) localsT.set(nm.text, q.type === 'formal_parameter' && field(q, 'type') ? { node: field(q, 'type') } : null); } } break; }
        case 'type_pattern': case 'record_pattern': { for (const c of kids(n)) if (c.type === 'identifier') localsT.set(c.text, null); break; }
      }
      for (const c of kids(n)) pre(c);
    };
    pre(bodyNode);

    const typeOfLocal = nm => {
      const t = localsT.get(nm); if (!t) return null;
      if (t.node) return R.typeFromNode(t.node, T);
      if (t.expr) return typeOf(t.expr, true);
      return null;
    };
    function typeOf(n, noLocal) {   // → fqn of an analyzed type, or null
      if (!n) return null;
      switch (n.type) {
        case 'this': return T.fqn;
        case 'identifier': {
          if (localsT.has(n.text) && !noLocal) return typeOfLocal(n.text);
          if (localsT.has(n.text)) return typeOfLocal(n.text);
          const f = fieldIn(T, n.text); if (f) return R.typeFromNode(f.f.typeNode, f.T);
          return null; }
        case 'parenthesized_expression': return typeOf(kids(n)[0]);
        case 'cast_expression': return R.typeFromNode(field(n, 'type'), T);
        case 'object_creation_expression': return R.typeFromNode(field(n, 'type'), T);
        case 'field_access': { const o = field(n, 'object'), nm = field(n, 'field').text;
          const ot = o.type === 'this' ? T.fqn : typeOf(o); if (ot) { const f = fieldIn(types.get(ot), nm); if (f) return R.typeFromNode(f.f.typeNode, f.T); } return null; }
        case 'method_invocation': {
          const o = field(n, 'object'); const nm = field(n, 'name').text; const argc = kids(field(n, 'arguments')).length;
          const ot = o ? (o.type === 'super' ? (R.superTypes(T)[0]?.fqn) : (o.type === 'this' ? T.fqn : (typeOf(o) || (o.type === 'identifier' ? staticType(o.text) : null)))) : T.fqn;
          if (!ot) return null; const r = methodsIn(types.get(ot), nm, argc); return r ? R.typeFromNode(r.m.returnTypeNode, r.T) : null; }
        default: return null;
      }
    }
    const staticType = nm => (localsT.has(nm) || fieldIn(T, nm)) ? null : R.resolveTypeName(nm, T);
    const isLocal = nm => localsT.has(nm);

    const read = (hit, ln) => { if (hit && !/(^|\.)(Logger|Log|HttpLogger)$/.test(hit.f.type.replace(/<.*>/, '')) && !/^(log|logger|LOG|LOGGER)$/.test(hit.f.name)) addEdge('reads', FROM, { t: hit.T.fqn, m: hit.f.id }, '', ln); };
    const write = (hit, ln, label) => { if (hit) addEdge('writes', FROM, { t: hit.T.fqn, m: hit.f.id }, label || '', ln); };
    // the parameter itself is stored (not merely read from): `x`, `(T) x`, `requireNonNull(x[, msg])`, `x != null ? x : dflt`, or the argument of an atomic `.set(x)`
    const storedIdent = n => { if (!n) return null;
      switch (n.type) {
        case 'identifier': return n;
        case 'parenthesized_expression': return storedIdent(kids(n)[0]);
        case 'cast_expression': return storedIdent(field(n, 'value'));
        case 'method_invocation': { const nm = field(n, 'name').text; const a = kids(field(n, 'arguments')); return (nm === 'requireNonNull' || nm === 'copyOf' || nm === 'unmodifiableList' || nm === 'unmodifiableSet' || nm === 'unmodifiableMap') && a.length ? storedIdent(a[0]) : null; }
        case 'ternary_expression': return storedIdent(field(n, 'consequence'))?.type === 'identifier' && paramIdx.has(storedIdent(field(n, 'consequence')).text) ? storedIdent(field(n, 'consequence')) : storedIdent(field(n, 'alternative'));
        case 'argument_list': return kids(n).length === 1 ? storedIdent(kids(n)[0]) : null;
        default: return null;
      } };
    const rhsParams = rhs => { const id = storedIdent(rhs); return id && paramIdx.has(id.text) && localsT.get(id.text)?.node === member.params[paramIdx.get(id.text)].typeNode ? [paramIdx.get(id.text)] : []; };
    const noteFlow = (hit, rhs) => { if (member && member.kind !== 'init' && hit) for (const i of rhsParams(rhs)) (member.flows ||= []).push({ param: i, field: hit.f.id, owner: hit.T.fqn }); };

    const argLabel = a => cleanType(a.text.replace(/\s+/g, ' ')).slice(0, 40);
    function handleInjection(calleeT, callee, args, ln) {
      if (!callee || !args.length) return;
      // flows are completed later (callee not scanned yet) → record the site
      flows.push({ FROM, calleeT, callee, args, ln, typeOfs: args.map(a => ({ text: argLabel(a), kind: a.type, type: argKind(a) })) });
    }
    const argKind = a => {
      if (a.type === 'method_reference' || a.type === 'lambda_expression') return 'callback';
      if (a.type === 'this') return T.fqn;
      const t = typeOf(a); return t || null;
    };

    function visit(n) {
      switch (n.type) {
        case 'marker_annotation': case 'annotation': case 'modifiers': return;
        case 'method_invocation': {
          const o = field(n, 'object'), nm = field(n, 'name').text, argsN = field(n, 'arguments'), args = kids(argsN), ln = line(n);
          let ownerT = null, ownerField = null;
          if (!o) ownerT = T.fqn;
          else if (o.type === 'this') ownerT = T.fqn;
          else if (o.type === 'super') ownerT = R.superTypes(T)[0]?.fqn ?? null;
          else {
            ownerT = typeOf(o);
            if (!ownerT && o.type === 'identifier') ownerT = staticType(o.text);
            if (!ownerT && o.type === 'field_access') ownerT = typeOf(o);
            // atomic holder write:  field.set(x)
            const fh = o.type === 'identifier' && !isLocal(o.text) ? fieldIn(T, o.text) : (o.type === 'field_access' && field(o, 'object').type === 'this' ? fieldIn(T, field(o, 'field').text) : null);
            if (fh && /^Atomic/.test(baseTypeName(fh.f.typeNode) || '') && ATOMIC_WRITE.has(nm)) { write(fh, ln, nm + '()'); noteFlow(fh, argsN); ownerField = fh; }
          }
          if (ownerT && types.has(ownerT)) {
            const hit = methodsIn(types.get(ownerT), nm, args.length);
            if (hit) { addEdge('calls', FROM, { t: hit.T.fqn, m: hit.m.id }, '', ln); handleInjection(hit.T, hit.m, args, ln); }
          }
          if (o) visitExprReceiver(o, ownerField);
          for (const a of args) visit(a);
          return; }
        case 'object_creation_expression': {
          const tn = field(n, 'type'); const ct = R.typeFromNode(tn, T); const args = kids(field(n, 'arguments') || n).filter(c => c.type !== 'class_body' && c !== tn && c.type !== 'type_arguments');
          const argsN = field(n, 'arguments'); const aList = argsN ? kids(argsN) : [];
          if (ct) { addEdge('instantiates', FROM, { t: ct, m: null }, kids(n).some(c => c.type === 'class_body') ? 'anonymous' : '', line(n));
            const c = ctorIn(types.get(ct), aList.length); if (c) handleInjection(types.get(ct), c.implicitRecord ? { implicitRecord: true, id: null, params: aList.map((_, i) => ({ i })) } : c, aList, line(n)); }
          const o = kids(n).find(c => c.type !== 'type_identifier' && c.type !== 'generic_type' && c.type !== 'scoped_type_identifier' && c.type !== 'argument_list' && c.type !== 'class_body' && c.type !== 'type_arguments' && c.type !== 'annotation' && c.type !== 'marker_annotation');
          for (const a of aList) visit(a);
          const body = kids(n).find(c => c.type === 'class_body'); if (body) visit(body);
          return; }
        case 'assignment_expression': {
          const l = field(n, 'left'), r = field(n, 'right'), op = field(n, 'operator')?.text ?? '=', ln = line(n);
          let hit = null;
          if (l.type === 'identifier' && !isLocal(l.text)) hit = fieldIn(T, l.text);
          else if (l.type === 'field_access' && field(l, 'object').type === 'this') hit = fieldIn(T, field(l, 'field').text);
          if (hit) { write(hit, ln); noteFlow(hit, r); if (op !== '=') read(hit, ln); }
          else visit(l);
          visit(r); return; }
        case 'update_expression': {
          const x = kids(n)[0]; let hit = null;
          if (x.type === 'identifier' && !isLocal(x.text)) hit = fieldIn(T, x.text);
          else if (x.type === 'field_access' && field(x, 'object').type === 'this') hit = fieldIn(T, field(x, 'field').text);
          if (hit) { write(hit, line(n)); read(hit, line(n)); } else visit(x); return; }
        case 'field_access': {
          const o = field(n, 'object'), nm = field(n, 'field').text;
          if (o.type === 'this') { read(fieldIn(T, nm), line(n)); return; }
          const ot = typeOf(o) || (o.type === 'identifier' ? staticType(o.text) : null);
          if (ot && types.has(ot)) { const f = fieldIn(types.get(ot), nm); if (f) read(f, line(n)); }
          visit(o); return; }
        case 'identifier': { if (!isLocal(n.text)) read(fieldIn(T, n.text), line(n)); return; }
        case 'method_reference': {
          const ch = n.children.filter(c => c.type !== '::'); const o = ch[0]; const nm = ch[ch.length - 1].text; const ln = line(n);
          let ot = null;
          if (o.type === 'this') ot = T.fqn;
          else if (o.type === 'super') ot = R.superTypes(T)[0]?.fqn ?? null;
          else { ot = typeOf(o); if (!ot && (o.type === 'identifier' || o.type === 'type_identifier' || o.type === 'scoped_identifier' || o.type === 'generic_type' || o.type === 'scoped_type_identifier')) ot = staticType(baseTypeName(o) || o.text) || R.resolveTypeName(baseTypeName(o) || o.text, T); }
          if (ot && types.has(ot)) {
            if (nm === 'new') addEdge('instantiates', FROM, { t: ot, m: null }, '::new', ln);
            else { const hit = methodsIn(types.get(ot), nm, -1); if (hit) addEdge('refs', FROM, { t: hit.T.fqn, m: hit.m.id }, argLabel(n), ln); }
          }
          if (o.type !== 'this' && o.type !== 'super') visitExprReceiver(o);
          return; }
        case 'class_body': for (const c of kids(n)) { if (c.type === 'method_declaration' || c.type === 'field_declaration' || c.type === 'constructor_declaration') { const b = field(c, 'body') || field(c, 'declarator'); if (c.type === 'field_declaration') for (const d of kids(c).filter(x => x.type === 'variable_declarator')) { const v = field(d, 'value'); if (v) visit(v); } else if (b) visit(b); } else visit(c); } return;
        case 'local_variable_declaration': for (const d of kids(n).filter(x => x.type === 'variable_declarator')) { const v = field(d, 'value'); if (v) visit(v); } return;
        case 'type_identifier': case 'generic_type': case 'integral_type': case 'floating_point_type': case 'boolean_type': case 'void_type': return;
        case 'scoped_identifier': return;
        default: for (const c of kids(n)) visit(c);
      }
    }
    // a method-call receiver is a read of the field it names (unless that was already counted as an atomic write)
    function visitExprReceiver(o, skipField) {
      if (skipField) return;
      if (o.type === 'identifier') { if (!isLocal(o.text)) read(fieldIn(T, o.text), line(o)); return; }
      visit(o);
    }
    visit(bodyNode);
  }

  for (const T of types.values()) {
    for (const m of T.methods) if (m.body) scanMember(T, m, m.body);
    for (const f of T.fields) if (f.init.node && !f.init.node.type.startsWith('enum')) {
      const dummy = { params: [], id: null, kind: 'init' };
      if (f.enumConst) continue;
      scanMember(T, dummy, f.init.node, true, f);
    }
    // inherit nothing implicitly; interface/abstract methods have no body
    if (T.extends.length) for (const s of T.extends) addEdge('extends', { t: T.fqn, m: null }, { t: s, m: null }, '', T.line);
    if (T.implements.length) for (const s of T.implements) addEdge('implements', { t: T.fqn, m: null }, { t: s, m: null }, '', T.line);
    // interface extends interface = generalization too
  }
  // ----- overrides / implements at METHOD level: a method that fulfils a method declared in a supertype -----
  // (a call through an interface is resolved to the interface's declaration; this arrow is what lets you follow it to the code that runs)
  const pkey = m => m.params.map(q => (baseTypeName(q.typeNode) || q.type).replace(/<.*>/g, '').split('.').pop()).join(',');
  for (const T of types.values()) for (const m of T.methods) {
    if (m.kind !== 'method' || m.mods.includes('static') || m.mods.includes('private')) continue;
    const seenT = new Set([T.fqn]); let level = R.superTypes(T);
    while (level.length) {
      const next = [];
      for (const S of level) {
        if (seenT.has(S.fqn)) continue; seenT.add(S.fqn);
        const same = S.methods.filter(x => x.kind === 'method' && x.name === m.name && x.params.length === m.params.length && !x.mods.includes('static') && !x.mods.includes('private'));
        const hit = same.find(x => pkey(x) === pkey(m)) || (same.length === 1 ? same[0] : null);
        if (hit) addEdge('overrides', { t: T.fqn, m: m.id }, { t: S.fqn, m: hit.id }, '', m.line); else next.push(...R.superTypes(S));
      }
      level = next;
    }
  }
  // implicit-record flows (positional)
  // ----- injections: argument at a call/new site whose parameter the callee stores into a field -----
  for (const s of flows) {
    const fl = s.callee.implicitRecord ? s.calleeT.components.map((c, i) => ({ param: i, field: 'f_' + c, owner: s.calleeT.fqn })) : (s.callee.flows || []);
    for (const f of fl) {
      const a = s.args[f.param]; const info = s.typeOfs[f.param]; if (!a || !info) continue;
      if (!info.type) continue;   // literals / strings / unresolved values are plain data, not collaborators
      addEdge('injects', s.FROM, { t: f.owner, m: f.field }, info.text, s.ln, { via: s.callee.id ? { t: s.calleeT.fqn, m: s.callee.id } : { t: s.calleeT.fqn, m: null }, argType: info.type });
    }
  }
  // drop self-referential noise: a member "reading" a field it only declares, etc.
  const list = [...edges.values()].filter(e => !(e.kind === 'reads' && e.from.t === e.to.t && e.from.m === e.to.m));
  if (model_warn) process.stderr.write('note: parse recovered from errors (likely Java 21+ syntax) in: ' + model_warn.join(', ') + '\n');
  return { label, types: [...types.values()], edges: list };
}

export function summarize(model) {
  const k = {}; for (const e of model.edges) k[e.kind] = (k[e.kind] || 0) + 1;
  return { types: model.types.length, fields: model.types.reduce((a, t) => a + t.fields.length, 0), methods: model.types.reduce((a, t) => a + t.methods.length, 0), edges: k };
}
