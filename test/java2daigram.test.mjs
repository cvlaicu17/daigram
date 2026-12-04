// java2daigram: the agreed rules, checked on a tiny fixture that mirrors the Skydio inventoryDiscovery wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dep = path.join(here, '..', 'java2daigram', 'node_modules', 'web-tree-sitter');
// Details are stored at the level of their box (as the engine's setDesc puts them): look one up by box path.
const descOf = (root, fid) => { const p = fid.split('/'), id = p.pop(); let L = root; for (const k of p) L = L.boxes[k].sub; return L.desc[id]; };
const allDesc = L => [L.desc, ...Object.values(L.boxes).filter(b => b.sub).flatMap(b => allDesc(b.sub))];
const skip = fs.existsSync(dep) ? false : 'run `npm install` in java2daigram/ first';

test('java2daigram: instantiation, late assignment and injection', { skip }, async () => {
  const { extractJava } = await import('../java2daigram/extract.mjs');
  const { emitDaigram } = await import('../java2daigram/emit.mjs');
  const model = await extractJava(path.join(here, 'fixtures/java'));
  const has = (kind, from, to, label) => model.edges.some(e => e.kind === kind && `${e.from.t}#${e.from.m || ''}` === from && `${e.to.t}#${e.to.m || ''}` === to && (label === undefined || e.label === label));
  assert.ok(has('instantiates', 'demo.Client#m_new', 'demo.Stream#'), 'Client() instantiates Stream');
  assert.ok(has('calls', 'demo.Client#m_start', 'demo.Stream#m_configure'), 'start() calls configure()');
  assert.ok(has('refs', 'demo.Client#m_start', 'demo.Client#m_discover'), 'start() passes this::discover');
  assert.ok(has('writes', 'demo.Stream#m_configure', 'demo.Stream#f_discovery'), 'configure() writes the field');
  assert.ok(has('injects', 'demo.Client#m_start', 'demo.Stream#f_discovery', 'this::discover'), 'the callback is injected into the field');
  assert.ok(has('reads', 'demo.Stream#m_run', 'demo.Stream#f_discovery'), 'run() reads the field');
  assert.ok(!model.edges.some(e => e.kind === 'injects' && e.to.m === 'f_ticks'), 'plain data is not an injection');

  const src = emitDaigram(model, { title: 't' });
  const stream = src.root.boxes.Stream;
  assert.equal(stream.sub.boxes.f_discovery.s, 'empty at decl · late: configure()', 'set-at badge');
  assert.equal(stream.sub.boxes.f_ticks.s, 'late: run()', 'ticks++ in run() makes it a late-set field');
  assert.ok(src.root.wires.some(w => w.from === 'Client/m_start' && w.to === 'Stream/f_discovery' && w.label.includes('this::discover')), 'injection arrow emitted');
  // details: one plain summary sentence first; generics are HTML-escaped (the pane uses innerHTML)
  const D = new Proxy({}, { get: (_, fid) => descOf(src.root, fid) });
  assert.equal(D['Stream/f_discovery'].d, 'Registered later by the client. Starts empty, filled in later by configure().');
  assert.equal(D['Stream/f_ticks'].d, 'Holds an int. Filled in later by run().');
  assert.equal(D['Client/m_new'].d, 'Builds a new Client.');
  assert.equal(D['Client/f_stream'].d, 'Holds a Stream. Set in the constructor.');
  assert.equal(D['Stream'].d, 'A stream whose discovery callback is only known after the client starts.');
  assert.equal(D['Client'].d, 'A class with 1 field and 3 methods. Creates Stream.');
  assert.match(D['Stream/f_discovery'].code, /AtomicReference&lt;Runnable&gt;/);
  assert.ok(!JSON.stringify(allDesc(src.root)).includes('<'), 'no raw < in details');
  assert.ok(src.root.flows.some(f => f.label === 'Stream.discovery lifecycle'), 'lifecycle flow emitted');
});

test('java2daigram: interface methods link to implementers; callbacks are described as hooks', { skip }, async () => {
  const { extractJava } = await import('../java2daigram/extract.mjs');
  const { emitDaigram } = await import('../java2daigram/emit.mjs');
  const model = await extractJava(path.join(here, 'fixtures/java/demo/hook'));
  assert.ok(model.edges.some(e => e.kind === 'overrides' && e.from.t === 'demo.hook.App' && e.from.m === 'm_onDone' && e.to.t === 'demo.hook.Listener' && e.to.m === 'm_onDone'), 'App.onDone overrides Listener.onDone');
  assert.ok(model.edges.some(e => e.kind === 'calls' && e.from.m === 'm_finish' && e.to.t === 'demo.hook.Listener' && e.to.m === 'm_onDone'), 'the call goes to the interface method');
  const src = emitDaigram(model, { title: 't' });
  assert.ok(src.root.wires.some(w => w.from === 'App/m_onDone' && w.to === 'Listener/m_onDone' && w.kind === 'realization'), 'implementation arrow emitted');
  assert.equal(descOf(src.root, 'Listener/m_onDone').d, 'Notification hook for outside code, implemented by App. Called by Notifier.finish().');
  assert.ok(descOf(src.root, 'Listener/m_onDone').pts.includes('implemented by: App.onDone()'));
  assert.ok(descOf(src.root, 'Listener/m_onDone').pts.includes('doc: Called when the work is done.'), 'the author\'s Javadoc is kept under Doc:');
  // the caller's side: its description says it is what notifies outside code (and does not repeat that as a plain call)
  assert.equal(descOf(src.root, 'Notifier/m_finish').d, 'Public method. Notifies outside code through Listener.onDone().');
  assert.equal(descOf(src.root, 'Notifier/f_listener').d, 'Holds the callback object that outside code plugs in (Listener). Set in the constructor.');
  // without the implementer in the analysed code the hook says what it is: outside code, no-op by default
  const alone = { ...model, types: model.types.filter(t => t.simple !== 'App'), edges: model.edges.filter(e => !/\.App$/.test(e.from.t)) };
  const L = descOf(src.root, 'Listener');
  assert.equal(L.d, 'The library calls these to tell outside code that something happened (done). All do nothing unless overridden.');
  assert.deepEqual(L.pts.slice(0, 4), ['events: done', 'called by: Notifier', 'outside code plugs in through: Notifier.new Notifier(Listener)'.replace('Notifier.new Notifier', 'new Notifier'), 'implemented by: App']);
  assert.equal(descOf(emitDaigram(alone, { title: 't' }).root, 'Listener/m_onDone').d, 'Notification hook for outside code (does nothing by default). Called by Notifier.finish().');
});

test('java2daigram --crc: collapsed classes become CRC cards with responsibilities and collaborators', { skip }, async () => {
  const { extractJava } = await import('../java2daigram/extract.mjs');
  const { emitDaigram } = await import('../java2daigram/emit.mjs');
  const model = await extractJava(path.join(here, 'fixtures/java'));
  const src = emitDaigram(model, { title: 't', crc: true });
  const C = src.root.boxes.Client, S = src.root.boxes.Stream;
  assert.equal(C.kind, 'crc'); assert.equal(C.cw, 9); assert.equal(C.ch, 3);
  assert.ok(C.resp.includes('creates Stream'), C.resp.join(' | '));
  assert.ok(C.resp.includes('start'), 'its public operation');
  assert.ok(C.resp.includes('keeps: stream'), 'its state');
  const row = (B, r) => B.collab[B.resp.indexOf(r)];
  assert.equal(row(C, 'start'), 'Stream', 'start() is what talks to Stream');
  assert.equal(row(C, 'creates Stream'), 'Stream');
  assert.equal(row(C, 'keeps: stream'), 'Stream', 'the field holds a Stream');
  assert.equal(C.collab.length, C.resp.length, 'one collaborator cell per responsibility');
  assert.equal(S.resp[0], 'A stream whose discovery callback is only known after the client starts', 'the Javadoc sentence leads');
  assert.ok(S.resp.includes('configure and run'));
  assert.ok(S.collab.every(c => c === ''), 'Stream needs nobody (AtomicReference / Runnable are plain library types)');
  assert.ok(C.sub && C.ecw, 'expanding still shows the members');
  assert.ok(![...C.resp, ...S.resp, ...C.collab].some(l => /\d+ more|…/.test(l)), 'nothing is shortened on a card');
  assert.ok(src.root.desc.Client.pts[0].startsWith('responsibility: '), 'the details pane repeats the card');
  assert.ok(!emitDaigram(model, { title: 't' }).root.boxes.Client.kind, 'without --crc: plain class boxes');
});

test('java2daigram --seq: a sequence diagram traced from one method (callbacks, loops, other threads)', { skip }, async () => {
  const { extractJava } = await import('../java2daigram/extract.mjs');
  const { emitSequence } = await import('../java2daigram/seq.mjs');
  // the Skydio wiring in miniature: start() hands this::discover to Stream, Stream.run() calls it back through the field
  const src = emitSequence(await extractJava(path.join(here, 'fixtures/java')), { entry: 'Client.start' });
  const R = src.root, lab = R.wires.map(w => `${w.from}>${w.to} ${w.label}`);
  assert.deepEqual(Object.keys(R.boxes), ['caller', 'Client', 'Stream'], 'lifelines in order of appearance');
  assert.ok(Object.values(R.boxes).every(b => b.kind === 'lifeline'));
  assert.deepEqual(lab, ['caller>Client start()', 'Client>Stream configure(this::discover)', 'Client>Stream run()', 'Stream>Client d.run() ⇒ discover()  [this::discover]'], lab.join(' | '));
  assert.ok(R.wires.every((w, i) => i === 0 || w.route.row > R.wires[i - 1].route.row), 'one row per message, top to bottom');
  const opt = R.zones.find(z => z.label === 'opt [d != null]');
  assert.ok(opt && opt.row < R.wires[3].route.row && R.wires[3].route.row < opt.row + opt.ch, 'the callback sits inside its if');
  assert.equal(R.zones[0].label, 'sd Client.start()');
  assert.ok(R.boxes.Stream.acts.length, 'activation bars');
  assert.throws(() => emitSequence({ types: [], edges: [] }, { entry: 'Nope.x' }), /no method/);

  // work handed to an executor runs later on its thread; a task that reschedules itself is marked, not expanded again
  const P = emitSequence(await extractJava(path.join(here, 'fixtures/java-async')), { entry: 'Poller.start' }).root;
  const pl = P.wires.map(w => `${w.from}>${w.to} ${w.kind} ${w.label}`);
  assert.ok(P.boxes.ScheduledExecutorService_ext && P.boxes.ScheduledExecutorService_ext.stereo === '«library»', 'library lifeline');
  assert.ok(pl.includes('Poller>ScheduledExecutorService_ext async execute(this::tick)'), pl.join(' | '));
  assert.ok(pl.includes('ScheduledExecutorService_ext>Poller async tick()'), 'the task arrives from the executor');
  assert.ok(pl.includes('Poller>Sink sync put(s)'));
  assert.ok(pl.some(l => /async tick\(\)  ↻ again$/.test(l)), 'rescheduling itself: ↻');
  const zl = P.zones.map(z => z.label);
  assert.ok(zl.includes('async [later, on a ScheduledExecutorService thread]') && zl.includes('loop [for each s in List.of("a", "b")]'), zl.join(' | '));
});


test('java2daigram writes the model through engine commands: details land at their box, a bad tree is refused', { skip }, async () => {
  const { buildRoot, treeCommands } = await import('../java2daigram/build.mjs');
  const tree = { grid: { cols: 20, rows: 10, cell: 50, gap: 5 }, zones: [{ col: 0, row: 0, cw: 12, ch: 6, label: 'pkg' }], flows: [{ label: 'f', nodes: ['A/m', 'B'] }],
    boxes: { A: { n: 'A', s: '', cls: 'blue', col: 1, row: 1, cw: 3, ch: 2, ecw: 14, ech: 4, sub: { boxes: { m: { n: 'm()', s: '', cls: '', col: 6, row: 1, cw: 4, ch: 1 } } } },
      B: { n: 'B', s: '', cls: '', col: 7, row: 1, cw: 3, ch: 2 } },
    wires: [{ from: 'A/m', to: 'B', label: 'calls', tag: 'calls' }, { from: 'A', to: 'B', path: [[4, 1], [5, 1], [6, 1]] }], desc: { A: { cat: 'class', d: 'a' }, 'A/m': { cat: 'method', d: 'm' } } };
  assert.deepEqual(treeCommands(tree).map(c => c.op), ['addBox', 'addSub', 'setOpenSize', 'addBox', 'addBox', 'addZone', 'setDesc', 'setDesc', 'addWire', 'addWire', 'addFlow']);
  const root = buildRoot(tree);
  assert.deepEqual(root.boxes.A.sub.boxes.m.col, 6, 'content keeps the cells the generator gave it');
  assert.deepEqual([root.boxes.A.ecw, root.boxes.A.ech], [14, 4]);
  assert.deepEqual([root.desc.A.d, descOf(root, 'A/m').d, root.desc['A/m']], ['a', 'm', undefined]);
  assert.deepEqual(root.wires.map(w => [w.id, w.from, w.to, w.route && w.route.level]), [['w0', 'A/m', 'B', undefined], ['w1', 'A', 'B', '']]);
  tree.boxes.B.col = 2;   // now overlaps A
  assert.throws(() => buildRoot(tree), /the engine refused .*"id":"B".* overlap box "A"/);
});

test('java2daigram --packages: packages hold list boxes of members; import and specter arrows carry details', { skip }, async () => {
  const { extractJava } = await import('../java2daigram/extract.mjs');
  const { emitPackages } = await import('../java2daigram/packages.mjs');
  const dir = path.join(here, 'fixtures/java'), model = await extractJava(dir);
  const desc = { packages: { 'demo.hook': 'Callback plumbing.' }, classes: { 'demo.Client': { d: 'The entry point.', pts: ['starts the stream'] } },
    members: { 'demo.Client#m_start': 'Starts everything.' }, uses: { 'demo.Client#m_start -> demo.Stream#m_configure': 'start() hands its callback to configure().' } };
  const src = emitPackages(model, { title: 't', roots: [dir], desc }), R = src.root;
  assert.deepEqual(Object.keys(R.boxes).sort(), ['p__base', 'p_hook'], 'one box per package (named relative to the common one)');
  const client = R.boxes.p__base.sub.boxes.Client;
  assert.equal(client.kind, 'list'); assert.ok(client.items.some(t => t.includes('start(')), 'members are list items');
  assert.equal(R.boxes.p__base.sub.desc.Client.d, 'The entry point.');
  const ix = client.items.findIndex(t => t.includes('start('));
  assert.equal(R.boxes.p__base.sub.desc.Client.items[ix].d, 'Starts everything.', 'an item has its own details');
  assert.equal(R.boxes.p_hook.d === undefined && R.desc.p_hook.d, 'Callback plumbing.');
  const sp = R.wires.find(w => w.from === 'p__base/Client' && w.fromItem === ix && w.to === 'p__base/Stream');
  assert.ok(sp && sp.toItem !== undefined && sp.tag === 'calls', 'a specter from start() to Stream.configure()');
  assert.equal(sp.desc.d, 'start() hands its callback to configure().');
  assert.ok(R.wires.every(w => w.fromItem === undefined || w.from !== w.to || w.toItem !== undefined), 'specters only reach other types (or two items)');
  assert.ok(R.wires.filter(w => w.tag === 'imports').every(w => w.fromItem === undefined && w.desc && /^import /.test(w.desc.code) && !w.desc.pts), 'imports are class to class');
  assert.equal(src.stats.specters, src.todo.uses.length); assert.equal(src.stats.items, src.todo.members.length);
});
