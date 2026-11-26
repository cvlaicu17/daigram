// java2daigram: the agreed rules, checked on a tiny fixture that mirrors the Skydio inventoryDiscovery wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dep = path.join(here, '..', 'java2daigram', 'node_modules', 'web-tree-sitter');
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
  const D = src.root.desc;
  assert.equal(D['Stream/f_discovery'].d, 'Registered later by the client. Starts empty, filled in later by configure().');
  assert.equal(D['Stream/f_ticks'].d, 'Holds an int. Filled in later by run().');
  assert.equal(D['Client/m_new'].d, 'Builds a new Client.');
  assert.equal(D['Client/f_stream'].d, 'Holds a Stream. Set in the constructor.');
  assert.equal(D['Stream'].d, 'A stream whose discovery callback is only known after the client starts.');
  assert.equal(D['Client'].d, 'A class with 1 field and 3 methods. Creates Stream.');
  assert.match(D['Stream/f_discovery'].code, /AtomicReference&lt;Runnable&gt;/);
  assert.ok(!JSON.stringify(D).includes('<'), 'no raw < in details');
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
  assert.equal(src.root.desc['Listener/m_onDone'].d, 'Notification hook for outside code, implemented by App. Called by Notifier.finish().');
  assert.ok(src.root.desc['Listener/m_onDone'].pts.includes('implemented by: App.onDone()'));
  assert.ok(src.root.desc['Listener/m_onDone'].pts.includes('doc: Called when the work is done.'), 'the author\'s Javadoc is kept under Doc:');
  // the caller's side: its description says it is what notifies outside code (and does not repeat that as a plain call)
  assert.equal(src.root.desc['Notifier/m_finish'].d, 'Public method. Notifies outside code through Listener.onDone().');
  assert.equal(src.root.desc['Notifier/f_listener'].d, 'Holds the callback object that outside code plugs in (Listener). Set in the constructor.');
  // without the implementer in the analysed code the hook says what it is: outside code, no-op by default
  const alone = { ...model, types: model.types.filter(t => t.simple !== 'App'), edges: model.edges.filter(e => !/\.App$/.test(e.from.t)) };
  const L = src.root.desc['Listener'];
  assert.equal(L.d, 'The library calls these to tell outside code that something happened (done). All do nothing unless overridden.');
  assert.deepEqual(L.pts.slice(0, 4), ['events: done', 'called by: Notifier', 'outside code plugs in through: Notifier.new Notifier(Listener)'.replace('Notifier.new Notifier', 'new Notifier'), 'implemented by: App']);
  assert.equal(emitDaigram(alone, { title: 't' }).root.desc['Listener/m_onDone'].d, 'Notification hook for outside code (does nothing by default). Called by Notifier.finish().');
});
