// Core (model + commands) tests — headless, through the same core block the page runs.
// Run: node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadDiagramHtml, writeHtml, replayHeadless, parseCommands } from "../daigram.mjs";

const ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TEMPLATE = path.join(ROOT_DIR, "diagram-template.html");
const fresh = () => loadDiagramHtml(fs.readFileSync(TEMPLATE, "utf8"));
const ok = r => { assert.equal(r.ok, true, r.error); return r; };
const plain = x => JSON.parse(JSON.stringify(x));   // the core runs in a vm sandbox: other-realm arrays
const bad = (r, re) => { assert.equal(r.ok, false); assert.match(r.error, re); return r; };

test("validation is strict: unknown op, unknown field, missing field, wrong type", () => {
  const { core, root } = fresh();
  bad(core.apply(root, { op: "nope" }), /unknown op "nope" — known: addBox/);
  bad(core.apply(root, { op: "moveBox", id: "a", col: 1, row: 1, x: 3 }), /unknown field "x"/);
  bad(core.apply(root, { op: "moveBox", id: "a", col: 1 }), /missing required field "row"/);
  bad(core.apply(root, { op: "addBox", col: -1, row: 0, cw: 1, ch: 1 }), /field "col" must be an integer >= 0/);
  bad(core.apply(root, { op: "setBox", id: "a", cls: "purple" }), /field "cls" must be space-separated box classes/);
  bad(core.apply(root, { op: "expand", id: "b" }), /view command/);
  bad(core.apply(root, "addBox"), /expected a JSON object/);
});

test("a failed command changes nothing", () => {
  const { core, root } = fresh(), h = core.hash(root);
  bad(core.apply(root, { op: "moveBox", id: "a", col: 7, row: 2 }), /overlap box "b"/);
  bad(core.apply(root, { op: "addWire", from: "a", to: "zzz" }), /no box "zzz"/);
  bad(core.apply(root, { op: "reparentBox", id: "b", parent: "b/h3", col: 0, row: 0 }), /into itself/);
  assert.equal(core.hash(root), h);
});

test("addBox: auto ids, overlap check, nested parent gets a sub-canvas, grid grows", () => {
  const { core, root } = fresh();
  assert.equal(ok(core.apply(root, { op: "addBox", col: 1, row: 12, cw: 2, ch: 1 })).fid, "n0");
  assert.equal(ok(core.apply(root, { op: "addBox", col: 4, row: 12, cw: 2, ch: 1 })).fid, "n1");
  bad(core.apply(root, { op: "addBox", id: "n0", col: 20, row: 20, cw: 1, ch: 1 }), /already exists/);
  assert.ok(root.GRID.rows >= 13);
  assert.equal(ok(core.apply(root, { op: "addBox", parent: "c", id: "x", col: 1, row: 1, cw: 2, ch: 1 })).fid, "c/x");
  assert.ok(root.BOX.c.sub && root.BOX.c.sub.BOX.x);
  bad(core.apply(root, { op: "addBox", parent: "c", col: 2, row: 1, cw: 1, ch: 1 }), /overlap box "x"/);
});

test("wires: address by from/to/nth, cross-level stored at the common ancestor", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addWire", from: "a", to: "c", label: "one" }));
  assert.equal(ok(core.apply(root, { op: "addWire", from: "a", to: "c", label: "two" })).nth, 1);
  ok(core.apply(root, { op: "setWire", from: "a", to: "c", nth: 1, style: "f2" }));
  assert.equal(root.W.find(w => w.label === "two").style, "f2");
  ok(core.apply(root, { op: "deleteWire", from: "a", to: "c" }));          // nth 0 = "one"
  assert.deepEqual(plain(root.W.filter(w => w.to === "c" && w.from === "a").map(w => w.label)), ["two"]);
  const r = ok(core.apply(root, { op: "addWire", from: "b/h1", to: "b/h3/w1" }));
  assert.equal(r.level, "b");
  assert.ok(root.BOX.b.sub.W.some(w => w.from === "h1" && w.to === "h3/w1"));
  bad(core.apply(root, { op: "deleteWire", from: "a", to: "g" }), /no wire a -> g/);
});

test("wire paths are validated: orthogonal, free cells, start/end next to the boxes", () => {
  const { core, root } = fresh();
  // a: col1 row2 3x2 (cols 1-3, rows 2-3); c: col7 row5 3x2 (cols 7-9, rows 5-6)
  const good = [[4, 3], [5, 3], [5, 4], [5, 5], [6, 5]];
  ok(core.apply(root, { op: "addWire", from: "a", to: "c", path: good }));
  bad(core.apply(root, { op: "addWire", from: "a", to: "c", path: [[4, 3], [5, 4], [6, 5]] }), /not orthogonal neighbours/);
  bad(core.apply(root, { op: "addWire", from: "a", to: "c", path: [[5, 3], [6, 3], [6, 4], [6, 5]] }), /must start on a cell next to "a"/);
  bad(core.apply(root, { op: "addWire", from: "a", to: "c", path: [[4, 3], [4, 2], [3, 2]] }), /inside box "a"/);
  bad(core.apply(root, { op: "addWire", from: "a", to: "b/h1", path: [[4, 3]] }), /same level/);
  ok(core.apply(root, { op: "setWire", from: "a", to: "c", path: null }));
  assert.equal(root.W.find(w => w.from === "a" && w.to === "c").path, undefined);
});

test("deleteBox prunes every wire that touches the subtree, at any level, and flows", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addWire", from: "a", to: "b/h2" }));            // stored at root, points into b
  ok(core.apply(root, { op: "deleteBox", id: "b" }));
  assert.equal(root.BOX.b, undefined);
  assert.ok(!root.W.some(w => w.from.startsWith("b") || w.to.startsWith("b")));
  assert.ok(!root.FLOWS.some(f => f.nodes.includes("b")));
  assert.equal(root.DESC.b, undefined);
});

test("reparentBox moves a subtree, keeps its inner wires, re-attaches the ones crossing out of it, remaps flows", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addSub", id: "c" }));
  ok(core.apply(root, { op: "addFlow", label: "deep", nodes: ["b/h3/w1"] }));
  const r = ok(core.apply(root, { op: "reparentBox", id: "b/h3", parent: "c", col: 1, row: 1 }));
  assert.equal(r.fid, "c/h3");
  assert.equal(root.BOX.b.sub.BOX.h3, undefined);
  assert.ok(root.BOX.c.sub.BOX.h3.sub.W.some(w => w.from === "w1" && w.to === "w2"));   // inner wire survives
  assert.ok(!root.BOX.b.sub.W.some(w => w.to === "h3"));                                  // h2 -> h3 left b's level…
  assert.deepEqual(plain(root.W.filter(w => w.to === "c/h3").map(w => [w.from, w.label])), [["b/h2", "write"]]);   // …and now lives at the root, label kept
  assert.deepEqual(plain(root.FLOWS.find(f => f.label === "deep").nodes), ["c/h3/w1"]);
  assert.equal(root.BOX.b.sub.DESC.h3, undefined);
  assert.ok(root.BOX.c.sub.DESC.h3);
});

test("queries: level listing, free check, catalog", () => {
  const { core, root } = fresh();
  const lv = ok(core.query(root, { q: "level", parent: "b" }));
  assert.deepEqual(plain(lv.boxes.map(b => b.fid).sort()), ["b/h1", "b/h2", "b/h3"]);
  assert.equal(lv.wires[0].from, "b/h1");
  assert.equal(ok(core.query(root, { q: "free", col: 1, row: 2, cw: 1, ch: 1 })).overlaps, "a");
  assert.equal(ok(core.query(root, { q: "free", col: 1, row: 2, cw: 1, ch: 1, except: "a" })).free, true);
  const cat = ok(core.query(root, { q: "commands" }));
  for (const k of ["addBox", "addWire", "reparentBox", "expand", "undo", "export"]) assert.ok(cat.commands[k], k);
  bad(core.query(root, { q: "view" }), /live page/);
});

test("saving keeps the CONFIG markers (generators still find them) and round-trips the model", () => {
  const d = fresh();
  ok(d.core.apply(d.root, { op: "addBox", n: "Saved", col: 1, row: 12, cw: 2, ch: 1 }));
  const html = writeHtml(d.core, d.html, d.root);
  assert.match(html, /\/\* =+ CONFIG \(edit this\) =+ \*\/\nlet GRID=[\s\S]*?\n\/\* =+ \*\//);   // the gen-*.py regex
  assert.match(html, /let BUILD="cli-/);
  const again = loadDiagramHtml(html);
  assert.equal(again.core.hash(again.root), d.core.hash(d.root));
  const twice = loadDiagramHtml(writeHtml(again.core, again.html, again.root));
  assert.equal(twice.core.hash(twice.root), d.core.hash(d.root));
});

test("headless replay mirrors the page's undo history", () => {
  const { core, root } = fresh(), s = "S";
  const header = { k: "session", session: s, seq: 0, state: { v: 4, root: core.serializeDiagram(root), expanded: [] } };
  const lines = [header], cmds = [
    { op: "addBox", col: 1, row: 12, cw: 2, ch: 1 }, { op: "setBox", id: "n0", n: "x" }, { op: "undo" }, { op: "redo" }, { op: "undo" }, { op: "undo" }];
  const live = core.buildDiagram(core.stateRoot(header.state)), hist = [core.hash(live)];
  let hi = 0;
  cmds.forEach((c, i) => {   // what the page would record
    let r;
    if (c.op === "undo") { if (hi > 0) hi--; r = { ok: true }; }
    else if (c.op === "redo") { if (hi < hist.length - 1) hi++; r = { ok: true }; }
    else { r = core.apply(live, c); hist.splice(hi + 1); hist.push(core.hash(live)); hi = hist.length - 1; }
    lines.push({ k: "cmd", session: s, seq: i + 1, src: "ui", cmd: c, ok: r.ok, h: hist[hi] });
  });
  const out = replayHeadless(core, lines);
  assert.equal(out.ok, true, JSON.stringify(out.diverged));
  assert.equal(out.hash, core.hash(root));          // two undos → back at the start
});

test("CLI apply: atomic on failure, writes on success, records the session", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dg-cli-")), f = path.join(dir, "d.html");
  fs.copyFileSync(TEMPLATE, f);
  const before = fs.readFileSync(f, "utf8"), cli = path.join(ROOT_DIR, "daigram.mjs");
  const fail = spawnSync("node", [cli, "apply", f, '[{"op":"addBox","col":1,"row":12,"cw":2,"ch":1},{"op":"moveBox","id":"a","col":7,"row":2}]'], { cwd: dir, encoding: "utf8" });
  assert.equal(fail.status, 1);
  assert.equal(fs.readFileSync(f, "utf8"), before);
  const out = execFileSync("node", [cli, "apply", f, '{"op":"addBox","n":"Hi","col":1,"row":12,"cw":2,"ch":1}'], { cwd: dir, encoding: "utf8" });
  const last = JSON.parse(out.trim().split("\n").pop());
  assert.equal(last.ok, true);
  assert.equal(loadDiagramHtml(fs.readFileSync(f, "utf8")).root.BOX.n0.n, "Hi");
  const recs = fs.readdirSync(path.join(dir, "recordings", "d"));
  assert.equal(recs.length, 2);
  const log = fs.readFileSync(path.join(dir, "recordings", "d", recs.sort()[1]), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(log[0].k, "session");
  assert.equal(log[1].cmd.op, "addBox");
});

test("parseCommands accepts JSONL with comments, a JSON array, or one object", () => {
  assert.equal(parseCommands('// c\n{"op":"a"}\n\n# x\n{"op":"b"}').length, 2);
  assert.equal(parseCommands('[{"op":"a"},{"op":"b"}]').length, 2);
  assert.throws(() => parseCommands('{"op":"a"}\n{oops}'), /line 2/);
});

test("a page's own .box.<cls> styles become valid classes", () => {
  const tpl = fs.readFileSync(TEMPLATE, "utf8");
  const plainTpl = loadDiagramHtml(tpl);
  bad(plainTpl.core.apply(plainTpl.root, { op: "setBox", id: "a", cls: "aws" }), /box classes from/);
  const d = loadDiagramHtml(tpl.replace("</style>", ".box.aws{background:#1c1533}.box.aws .n{color:#fff}\n</style>"));
  ok(d.core.apply(d.root, { op: "setBox", id: "a", cls: "aws multi" }));
  bad(d.core.apply(d.root, { op: "setBox", id: "a", cls: "container" }), /box classes from/);   // engine state classes stay out
});

test("upgrade swaps the engine but keeps CONFIG, title, header, BUILD and the page's own CSS", async () => {
  const { upgradeHtml } = await import("../daigram.mjs");
  const tpl = fs.readFileSync(TEMPLATE, "utf8");
  const d = fresh(); ok(d.core.apply(d.root, { op: "addBox", n: "Old one", col: 1, row: 12, cw: 2, ch: 1 }));
  const old = d.core.spliceConfig(tpl, d.root)
    .replace(/<title>[^<]*<\/title>/, "<title>My C2 view</title>")
    .replace(/<h1>[^<]*<\/h1>/, "<h1>My header</h1>")
    .replace(/let BUILD="[^"]*"/, 'let BUILD="b42"')
    .replace("</style>", "  .box.wip{border-style:dashed}\n</style>")
    .replace("function pathFits(", "function OLD_ENGINE_MARK(){}\nfunction pathFits(");   // stand-in for an older engine
  const { html, kept } = upgradeHtml(old, tpl);
  assert.ok(!html.includes("OLD_ENGINE_MARK"));
  assert.match(html, /<title>My C2 view<\/title>/); assert.match(html, /<h1>My header<\/h1>/); assert.match(html, /let BUILD="b42"/);
  assert.deepEqual(kept.css, [".box.wip{border-style:dashed}"]);
  const a = loadDiagramHtml(old), b = loadDiagramHtml(html);
  assert.equal(b.core.hash(b.root), a.core.hash(a.root));
  assert.equal(upgradeHtml(html, tpl).html, html);   // idempotent
});

/* ---- expand reflow (task 2.1) ---- */
const lay = (core, root, expanded) => { const r = core.query(root, { q: "layout", expanded }); assert.equal(r.ok, true, r.error);
  return Object.assign(r, { at: Object.fromEntries(r.boxes.map(b => [b.fid, [b.col, b.row, b.cw, b.ch]])) }); };
// a level built from compact specs: {id:[col,row,cw,ch, sub?]} — sub = a list of [cols,rows] content size
function level(core, spec, zones = []) {
  const root = core.normDiag({ GRID: { cols: 40, rows: 30, cell: 64, gap: 5 } });
  for (const [id, [col, row, cw, ch, inner]] of Object.entries(spec)) {
    root.BOX[id] = { n: id, s: "", cls: "", col, row, cw, ch };
    if (inner) root.BOX[id].sub = core.normDiag({ BOX: { x: { n: "x", s: "", cls: "", col: 0, row: 0, cw: inner[0], ch: inner[1] } } });
  }
  root.ZONES = zones.map(([col, row, cw, ch]) => ({ col, row, cw, ch, label: "", kind: "" }));
  return root;
}

test("reflow: nothing expanded → nothing moves; the sample with everything expanded has no overlaps", () => {
  const { core, root } = fresh();
  const base = lay(core, root, []), all = core.query(root, { q: "layout", all: true });
  for (const id of Object.keys(root.BOX)) assert.deepEqual(plain(base.at[id].slice(2)), [root.BOX[id].cw, root.BOX[id].ch]);
  assert.deepEqual(plain(all.overlaps), []);
});

test("reflow: a box diagonal to a container that grows both ways is pushed (the old Output-G bug), by the shorter push", () => {
  const { core } = fresh();
  const root = level(core, { p: [0, 0, 2, 2, [10, 3]], y: [4, 3, 2, 2] });   // p grows to 12x6; y sits diagonally
  const r = lay(core, root, ["p"]);
  assert.deepEqual(plain(r.overlaps), []);
  assert.deepEqual(plain(r.at.p), [0, 0, 12, 6]);
  assert.deepEqual(plain(r.at.y), [4, 7, 2, 2]);   // down by 4 (to row 6 + 1-cell channel) beats right by 9
});

test("reflow: only what the container runs into moves; touching boxes stay touching, gaps shrink to 1 at most", () => {
  const { core } = fresh();
  const root = level(core, { p: [0, 0, 2, 2, [6, 1]], q: [10, 0, 3, 2], r: [13, 0, 3, 2], far: [0, 10, 2, 2] });
  let L = lay(core, root, ["p"]);                      // p grows to 8 wide: still short of q (col 10)
  assert.deepEqual(plain([L.at.q, L.at.r, L.at.far]), [[10, 0, 3, 2], [13, 0, 3, 2], [0, 10, 2, 2]]);
  root.BOX.p.sub.BOX.x.cw = 12;                        // now p (14 wide) runs into q
  L = lay(core, root, ["p"]);
  assert.deepEqual(plain(L.at.q), [15, 0, 3, 2]);      // pushed to p's right edge + 1-cell channel
  assert.deepEqual(plain(L.at.r), [18, 0, 3, 2]);      // r was touching q: still touching
  assert.deepEqual(plain(L.at.far), [0, 10, 2, 2]);    // below p but out of its way: untouched
});

test("reflow: a zone moves as one rigid group and grows around its own expanding member", () => {
  const { core } = fresh();
  const root = level(core, { p: [1, 1, 2, 2, [10, 3]], m1: [6, 1, 2, 2], m2: [6, 4, 2, 2] }, [[0, 0, 4, 4], [5, 0, 4, 7]]);
  const L = lay(core, root, ["p"]);
  assert.deepEqual(plain(L.overlaps), []);
  const dz = L.at.m1[0] - 6;                            // the right zone's members moved by the same delta
  assert.ok(dz > 0); assert.equal(L.at.m2[0] - 6, dz); assert.equal(L.at.m1[1], 1); assert.equal(L.at.m2[1], 4);
  const [zl, zr] = L.zones;                             // left zone wraps grown p with its margins; right zone shifted, same size
  assert.deepEqual(plain([zl.col, zl.row, zl.cw, zl.ch]), [0, 0, 14, 8]);
  assert.deepEqual(plain([zr.col - dz, zr.row, zr.cw, zr.ch]), [5, 0, 4, 7]);
  assert.ok(zr.col >= zl.col + zl.cw);                  // zones don't overlap either
});

test("every expansion of every bundled diagram is overlap-free", () => {
  for (const f of [TEMPLATE, path.join(ROOT_DIR, "examples", "example-webapp.html")]) {
    const d = loadDiagramHtml(fs.readFileSync(f, "utf8")), subs = d.core.allSubFids(d.root, "", []);
    for (const ex of [subs, ...subs.map(s => s.split("/").map((_, i, a) => a.slice(0, i + 1).join("/")))])
      assert.deepEqual(plain(d.core.query(d.root, { q: "layout", expanded: ex }).overlaps), [], f + " " + ex);
  }
});

test("code listings are a box field; upgrade refuses to drop fields this engine doesn't know", async () => {
  const { upgradeHtml } = await import("../daigram.mjs");
  const d = fresh();
  ok(d.core.apply(d.root, { op: "addBox", n: "Main.java", cls: "code", code: "class Main {}", col: 1, row: 12, cw: 4, ch: 3 }));
  ok(d.core.apply(d.root, { op: "setBox", id: "n0", code: "class Main { }" }));
  assert.equal(ok(d.core.query(d.root, { q: "box", id: "n0" })).code, "class Main { }");
  ok(d.core.apply(d.root, { op: "setBox", id: "n0", code: null })); assert.equal(d.root.BOX.n0.code, undefined);
  d.root.BOX.a.shape = "cloud";   // a field only some patched engine understood
  assert.deepEqual(plain(d.core.unknownFields(d.root)), { box: ["shape"], wire: [] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dg-up-")), f = path.join(dir, "x.html");
  fs.writeFileSync(f, d.core.spliceConfig(fs.readFileSync(TEMPLATE, "utf8"), d.root));
  const r = spawnSync("node", [path.join(ROOT_DIR, "daigram.mjs"), "upgrade", f], { encoding: "utf8" });
  assert.equal(r.status, 1); assert.match(r.stdout, /unknownFields/);
  assert.ok(upgradeHtml(fs.readFileSync(f, "utf8"), fs.readFileSync(TEMPLATE, "utf8")).html);   // the library call itself still works (--force path)
});

/* ---- UML entities (task 2.3) ---- */
test("UML box kinds and fields are validated and stored minimally", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addBox", id: "k", n: "Klass", kind: "class", abstract: true, stereo: "entity", attrs: ["- a: int"], ops: ["+ f()"], col: 1, row: 12, cw: 4, ch: 3 }));
  assert.deepEqual(plain(root.BOX.k), { n: "Klass", s: "", cls: "", col: 1, row: 12, cw: 4, ch: 3, kind: "class", stereo: "entity", attrs: ["- a: int"], ops: ["+ f()"], abstract: true });
  ok(core.apply(root, { op: "setBox", id: "k", kind: "box", abstract: false, stereo: null, attrs: null }));
  assert.deepEqual(plain(Object.keys(root.BOX.k).sort()), ["ch", "cls", "col", "cw", "n", "ops", "row", "s"]);
  bad(core.apply(root, { op: "setBox", id: "k", kind: "blob" }), /box kind \(UML shape\)/);
  bad(core.apply(root, { op: "setBox", id: "k", acts: [[3, 1]] }), /firstRow,lastRow/);
  for (const kind of core.BOX_KINDS) ok(core.apply(root, { op: "setBox", id: "a", kind }));
});

test("sequence messages may cross other lifelines below their heads, but not their heads or other boxes", () => {
  const { core, root } = fresh();
  for (const [id, c] of [["la", 40], ["lb", 46], ["lc", 52]]) ok(core.apply(root, { op: "addBox", id, n: id, kind: "lifeline", col: c, row: 20, cw: 3, ch: 8 }));
  ok(core.apply(root, { op: "addWire", from: "la", to: "lc", kind: "sync", label: "across", row: 23 }));
  bad(core.apply(root, { op: "addWire", from: "la", to: "lc", kind: "sync", row: 20 }), /inside box "lb"/);   // through lb's head
  ok(core.apply(root, { op: "addBox", id: "plain", n: "plain", col: 49, row: 25, cw: 2, ch: 1 }));
  bad(core.apply(root, { op: "addWire", from: "la", to: "lc", kind: "sync", row: 25 }), /inside box "plain"/);
});

test("crc cards: kind crc keeps resp / collab lists; setBox changes or removes them", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addBox", id: "card", n: "Stream", kind: "crc", resp: ["opens sockets", "reconnects"], collab: ["Listener"], col: 30, row: 30, cw: 9, ch: 3 }));
  let b = core.query(root, { q: "box", id: "card" });
  assert.equal(b.kind, "crc"); assert.deepEqual(plain(b.resp), ["opens sockets", "reconnects"]); assert.deepEqual(plain(b.collab), ["Listener"]);
  ok(core.apply(root, { op: "setBox", id: "card", collab: ["Listener", "HttpClient (ext)"] }));
  assert.deepEqual(plain(core.query(root, { q: "box", id: "card" }).collab), ["Listener", "HttpClient (ext)"]);
  ok(core.apply(root, { op: "setBox", id: "card", resp: null }));
  assert.ok(!("resp" in core.query(root, { q: "box", id: "card" })), "null removes the list");
  bad(core.apply(root, { op: "setBox", id: "card", resp: "not a list" }), /list of strings/);
});

test("arrow tags: stored on addWire, changed / cleared by setWire, listed by the level query", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addWire", from: "a", to: "c", tag: "calls" }));
  assert.equal(root.W[root.W.length - 1].tag, "calls");
  assert.ok(core.query(root, { q: "level", parent: "" }).wires.some(w => w.from === "a" && w.to === "c" && w.tag === "calls"));
  ok(core.apply(root, { op: "setWire", from: "a", to: "c", tag: "reads" }));
  assert.equal(root.W[root.W.length - 1].tag, "reads");
  ok(core.apply(root, { op: "setWire", from: "a", to: "c", tag: null }));
  assert.ok(!("tag" in root.W[root.W.length - 1]), "null removes the tag");
  ok(core.apply(root, { op: "setWire", from: "a", to: "c", tag: "calls" }));
  const t = core.query(root, { q: "tags" });
  assert.equal(t.tags.calls, 1); assert.ok(t.untagged >= 0);
  bad(core.apply(root, { op: "showTag", tag: "calls", on: false }), /view command/);
});

test("UML arrow kinds, overrides and end labels", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addWire", from: "a", to: "c", kind: "composition", fromLabel: "1", toLabel: "0..*" }));
  const w = root.W[root.W.length - 1];
  assert.deepEqual(plain(core.wireLook(w)), { line: "solid", head: "none", tail: "fdiamond", stereo: "" });
  ok(core.apply(root, { op: "setWire", from: "a", to: "c", line: "dotted", head: "open" }));
  assert.deepEqual(plain(core.wireLook(w)), { line: "dotted", head: "open", tail: "fdiamond", stereo: "" });
  ok(core.apply(root, { op: "setWire", from: "a", to: "c", head: null, kind: "include" }));
  assert.deepEqual(plain(core.wireLook(w)), { line: "dotted", head: "open", tail: "none", stereo: "«include»" });
  assert.deepEqual(plain(core.wireLook({})), { line: "solid", head: "arrow", tail: "none", stereo: "" });   // old wires: unchanged look
  bad(core.apply(root, { op: "addWire", from: "a", to: "c", kind: "inheritance" }), /arrow kind/);
  bad(core.apply(root, { op: "addWire", from: "a", to: "c", head: "star" }), /arrow-end marker/);
});

test("row arrows (sequence messages) and self-messages are validated", () => {
  const { core } = fresh();
  const root = core.normDiag({ GRID: { cols: 30, rows: 20, cell: 64, gap: 5 } });
  for (const [id, col] of [["u", 1], ["c", 6], ["s", 11]]) ok(core.apply(root, { op: "addBox", id, kind: "lifeline", col, row: 1, cw: 3, ch: 8 }));
  ok(core.apply(root, { op: "addWire", from: "u", to: "c", kind: "sync", row: 3 }));
  ok(core.apply(root, { op: "addWire", from: "s", to: "c", kind: "reply", row: 4 }));   // right to left
  ok(core.apply(root, { op: "addWire", from: "c", to: "c", label: "self()", row: 5 }));
  bad(core.apply(root, { op: "addWire", from: "c", to: "c" }), /needs row/);
  bad(core.apply(root, { op: "addWire", from: "u", to: "c", row: 12 }), /outside box rows/);
  bad(core.apply(root, { op: "addWire", from: "c", to: "c", row: 8 }), /outside box rows/);   // the loop returns on row 9
  ok(core.apply(root, { op: "addWire", from: "u", to: "s", row: 6 }));   // across c's lifeline (see-through below its head)
  bad(core.apply(root, { op: "addWire", from: "u", to: "s", row: 1 }), /inside box "c"/);   // c's head is in the way
  bad(core.apply(root, { op: "addWire", from: "u", to: "c", row: 3, path: [[4, 3]] }), /either path or row/);
  ok(core.apply(root, { op: "addBox", id: "below", col: 2, row: 12, cw: 2, ch: 1 }));
  bad(core.apply(root, { op: "addWire", from: "u", to: "below", row: 3 }), /overlap in columns/);
  assert.deepEqual(plain(core.rowCells(root.BOX.s, root.BOX.c, 4).cells), [[10, 4], [9, 4]]);
});

test("UML zones: frame / boundary / lane with operand dividers", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addZone", col: 0, row: 12, cw: 6, ch: 6, label: "alt [ok]", kind: "frame", dividers: [[3, "[else]"]] }));
  ok(core.apply(root, { op: "setZone", index: 3, kind: "lane", dividers: null }));
  assert.equal(root.ZONES[3].dividers, undefined);
  bad(core.apply(root, { op: "addZone", col: 0, row: 0, cw: 1, ch: 1, dividers: [[0, "x"]] }), /row, label/);
  bad(core.apply(root, { op: "addZone", col: 0, row: 0, cw: 1, ch: 1, kind: "swim" }), /zone kind/);
});

test("the UML showcase builds from its command file and every expansion is overlap-free", () => {
  const d = fresh(), root = d.core.normDiag({ GRID: { cols: 18, rows: 11, cell: 64, gap: 5 } });
  const cmds = parseCommands(fs.readFileSync(path.join(ROOT_DIR, "examples", "uml-showcase.cmds.jsonl"), "utf8"));
  for (const c of cmds) ok(d.core.apply(root, c));
  assert.deepEqual(plain(d.core.query(root, { q: "layout", all: true }).overlaps), []);
  assert.equal(new Set(Object.values(root.BOX).map(b => b.kind || "box")).size, d.core.BOX_KINDS.length - 1);   // every kind but plain "box"
  assert.deepEqual(plain(d.core.unknownFields(root)), { box: [], wire: [] });
});

/* ---- source files (.daigram.json) ↔ built .html ---- */
test("source format: one entity per line, build → extract round-trips exactly", async () => {
  const m = await import("../daigram.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dg-src-")), cli = path.join(ROOT_DIR, "daigram.mjs"), f = path.join(dir, "sys.daigram.json");
  execFileSync("node", [cli, "new", f, "--title", "My <system>"]);
  execFileSync("node", [cli, "apply", f, '[{"op":"addBox","id":"a","n":"A","col":1,"row":1,"cw":3,"ch":2},{"op":"addBox","id":"b","n":"B","col":6,"row":1,"cw":3,"ch":2},{"op":"addWire","from":"a","to":"b"}]', "--no-rec"]);
  const text = fs.readFileSync(f, "utf8"), src = m.readSource(text);
  assert.equal(src.title, "My <system>");
  assert.match(text, /\n {6}"a": \{"n":"A",.*"col":1,"row":1,.*\},?\n/);          // a box is one line
  assert.match(text, /"wires": \[\n {6}\{"from":"a","to":"b"\}\n/);                 // lists are one item per line
  execFileSync("node", [cli, "apply", f, '{"op":"moveBox","id":"b","col":7,"row":1}', "--no-rec"]);
  const after = fs.readFileSync(f, "utf8").split("\n"), before = text.split("\n");
  assert.equal(after.filter((l, i) => l !== before[i]).length, 1);                  // moving a box changes exactly one line
  execFileSync("node", [cli, "build", f]);
  const html = fs.readFileSync(path.join(dir, "sys.html"), "utf8");
  assert.match(html, /<title>My &lt;system&gt;<\/title>/); assert.match(html, /let SOURCE=null;/); assert.match(html, /let BUILD="src-/);
  execFileSync("node", [cli, "extract", path.join(dir, "sys.html"), "-o", path.join(dir, "back.daigram.json")]);
  assert.equal(fs.readFileSync(path.join(dir, "back.daigram.json"), "utf8"), fs.readFileSync(f, "utf8"));
  const q = JSON.parse(execFileSync("node", [cli, "query", f, '{"q":"box","id":"b"}'], { encoding: "utf8" }));
  assert.equal(q.col, 7);
});

test("extract keeps a page's own CSS and header; build puts them back", async () => {
  const m = await import("../daigram.mjs"), tpl = fs.readFileSync(TEMPLATE, "utf8");
  const old = tpl.replace("</style>", "  .box.aws{background:#1c1533;border-color:#a371f7}\n</style>")
    .replace(/<title>[^<]*<\/title>/, "<title>C2 view</title>")
    .replace(/<h1>[^<]*<\/h1>\s*<p>[\s\S]*?<\/p>/, "<h1>C2 — current</h1>\n  <p>As <b>deployed</b>.</p>");
  const { src } = m.htmlToSource(old, tpl);
  assert.deepEqual(plain({ title: src.title, heading: src.heading, intro: src.intro, css: src.css }),
    { title: "C2 view", heading: "C2 — current", intro: "As <b>deployed</b>.", css: [".box.aws{background:#1c1533;border-color:#a371f7}"] });
  const html = m.sourceToHtml(src, tpl);
  assert.match(html, /<h1>C2 — current<\/h1>\s*<p>As <b>deployed<\/b>\.<\/p>/); assert.match(html, /\.box\.aws\{/);
  const d = m.loadAny((() => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dg-x-")), "v.daigram.json"); fs.writeFileSync(f, m.sourceText(src)); return f; })());
  ok(d.core.apply(d.root, { op: "setBox", id: "a", cls: "aws" }));                   // own classes are valid in a source too
});

/* ---- expanded size (setOpenSize) and drawing inside expanded boxes ---- */
test("addSub gives a drawing area; setOpenSize sets the expanded size, never the collapsed one, and pushes neighbours", () => {
  const { core } = fresh(), root = level(core, { p: [1, 1, 3, 2], q: [6, 1, 3, 2] });
  ok(core.apply(root, { op: "addSub", id: "p" }));
  let L = lay(core, root, ["p"]);
  assert.deepEqual(plain(L.at.p.slice(2)), [8 + 2, 5 + 3]);                      // 8x5 area + margins/header
  ok(core.apply(root, { op: "setOpenSize", id: "p", cw: 12, ch: 6 }));
  assert.deepEqual(plain([root.BOX.p.cw, root.BOX.p.ch, root.BOX.p.ecw, root.BOX.p.ech]), [3, 2, 12, 6]);
  L = lay(core, root, ["p"]);
  assert.deepEqual(plain(L.overlaps), []);
  assert.ok(L.at.q[0] >= L.at.p[0] + L.at.p[2] + 1 || L.at.q[1] >= L.at.p[1] + L.at.p[3] + 1, "q pushed clear of p");
  bad(core.apply(root, { op: "setOpenSize", id: "q", cw: 4, ch: 4 }), /no sub-canvas/);
});

test("a sized box shows its sub-canvas at its own coordinates: drawing at the top-left moves nothing else", () => {
  const { core } = fresh(), root = level(core, { p: [0, 0, 3, 2] });
  ok(core.apply(root, { op: "addSub", id: "p" }));
  ok(core.apply(root, { op: "addBox", parent: "p", id: "x", col: 4, row: 2, cw: 2, ch: 1 }));
  const before = lay(core, root, ["p"]).at["p/x"];
  ok(core.apply(root, { op: "addBox", parent: "p", id: "y", col: 0, row: 0, cw: 2, ch: 1 }));
  const after = lay(core, root, ["p"]);
  assert.deepEqual(plain(after.at["p/x"]), plain(before));                         // x did not jump
  assert.deepEqual(plain(after.at["p/y"].slice(0, 2)), [1, 2]);                      // (0,0) = just inside margin + header
});

test("setOpenSize on an auto-fit box re-bases its content so nothing moves on screen", () => {
  const { core, root } = fresh();                                                    // the sample's b: content starts at col 0 / row 2
  const pos = L => Object.fromEntries(L.boxes.filter(b => b.fid.startsWith("b/")).map(b => [b.fid, [b.col - L.at.b[0], b.row - L.at.b[1]]]));
  const before = pos(lay(core, root, ["b"]));
  const r = ok(core.apply(root, { op: "setOpenSize", id: "b", cw: 20, ch: 8 }));
  assert.deepEqual(plain(r.rebased), [0, -2]);
  assert.deepEqual(pos(lay(core, root, ["b"])), before);
});

test("arrows travel across levels: stored at the common ancestor, kept when an end is re-parented", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addBox", parent: "c", id: "x", n: "X", col: 1, row: 1, cw: 3, ch: 2 }));
  assert.equal(ok(core.apply(root, { op: "addWire", from: "b/h2", to: "c/x", label: "cross", kind: "dependency" })).level, "");
  assert.equal(ok(core.apply(root, { op: "addWire", from: "b/h1", to: "b/h3/w2", label: "into" })).level, "b");
  const seen = ex => plain(core.query(root, { q: "layout", expanded: ex }).boxes.map(b => b.fid));
  const shown = (ex, from, to) => seen(ex).includes(from) && seen(ex).includes(to);   // the page draws a wire iff both ends are displayed
  assert.equal(shown([], "b/h2", "c/x"), false); assert.equal(shown(["b"], "b/h2", "c/x"), false); assert.equal(shown(["b", "c"], "b/h2", "c/x"), true);
  assert.equal(shown(["b"], "b/h1", "b/h3/w2"), false); assert.equal(shown(["b", "b/h3"], "b/h1", "b/h3/w2"), true);
  ok(core.apply(root, { op: "reparentBox", id: "c/x", parent: "b", col: 1, row: 6 }));       // x moves next to h2 → the arrow becomes local to b
  assert.deepEqual(plain(root.BOX.b.sub.W.filter(w => w.label === "cross")), [{ from: "h2", to: "x", label: "cross", kind: "dependency" }]);
  assert.equal(root.W.some(w => w.label === "cross"), false);
  ok(core.apply(root, { op: "reparentBox", id: "b/h1", parent: "", col: 1, row: 12 }));      // h1 leaves b → its arrow into b/h3 goes up to the root
  assert.deepEqual(plain(root.W.filter(w => w.label === "into").map(w => [w.from, w.to])), [["h1", "b/h3/w2"]]);
});

test("simplify: a box, everything it connects to (even in collapsed boxes), relative order kept, space squeezed out", () => {
  const { core } = fresh();
  const G = { cols: 100, rows: 100, cell: 64, gap: 5 };
  const leaf = (col, row, extra = {}) => ({ n: "x", s: "", cls: "", col, row, cw: 3, ch: 2, ...extra });
  const root = core.buildDiagram({ grid: G, boxes: {
    a: { ...leaf(2, 2), n: "A", cw: 6, ch: 2, sub: { grid: G, boxes: { a1: leaf(1, 1), a2: leaf(1, 20) }, wires: [{ from: "a2", to: "a1" }], zones: [], desc: { a1: { d: "first" } }, flows: [] } },
    b: { ...leaf(60, 40), n: "B", cw: 6, ch: 2, sub: { grid: G, boxes: { b1: leaf(1, 1), b2: leaf(1, 15) }, wires: [], zones: [], desc: {}, flows: [] } },
    c: leaf(30, 90), d: leaf(80, 3),
  }, wires: [{ from: "a/a1", to: "b/b1", label: "calls", tag: "calls", style: "blue", path: [[1, 1]] }, { from: "c", to: "d" }], zones: [], desc: {}, flows: [] });
  const r = ok(core.query(root, { q: "simplify", id: "b/b1", expanded: [] }));   // nothing is expanded: a's parent is collapsed
  assert.equal(r.neighbours, 1); assert.equal(r.arrows, 1);
  const m = core.buildDiagram(r.root);
  assert.deepEqual(plain(Object.keys(m.BOX).sort()), ["a", "b"], "only the parents of the connected boxes remain");
  assert.deepEqual(plain(Object.keys(m.BOX.a.sub.BOX)), ["a1"], "a2 is not connected: left out");
  assert.deepEqual(plain(Object.keys(m.BOX.b.sub.BOX)), ["b1"]);
  assert.deepEqual(plain(m.W.map(w => [w.from, w.to, w.label, w.tag, w.style])), [["a/a1", "b/b1", "calls", "calls", "blue"]], "arrow copied (tag, label, style)");
  assert.equal(m.W[0].path, undefined, "its path is dropped: it auto-routes");
  assert.equal(m.BOX.a.sub.DESC.a1.d, "first", "details come along");
  assert.deepEqual(plain(r.expanded.sort()), ["a", "b"]);
  assert.ok(m.BOX.a.col < m.BOX.b.col && m.BOX.a.row < m.BOX.b.row, "a was left of and above b: still is");
  const lay = ok(core.query(m, { q: "layout", all: true }));
  assert.deepEqual(plain(lay.overlaps), []);
  const orig = ok(core.query(root, { q: "layout", expanded: ["a", "b"] }));
  assert.ok(lay.w < orig.w / 2 && lay.h < orig.h / 2, "brought together: " + lay.w + "x" + lay.h + " vs " + orig.w + "x" + orig.h);
  // a shrunk box is just itself: its members' arrows are not its own, and it is not opened
  const shrunk = ok(core.query(root, { q: "simplify", id: "a", expanded: [] }));
  assert.equal(shrunk.neighbours, 0); assert.deepEqual(plain(shrunk.expanded), []);
  assert.deepEqual(plain(Object.keys(core.buildDiagram(shrunk.root).BOX)), ["a"]); assert.equal(core.buildDiagram(shrunk.root).BOX.a.sub, undefined);
  const opened = ok(core.query(root, { q: "simplify", id: "a", expanded: ["a"] }));   // open: it owns its inside arrows
  assert.equal(opened.neighbours, 2, "its member a1 and b1"); assert.deepEqual(plain(opened.expanded.sort()), ["a", "b"]);
  // a focus with no arrows is just itself; internal arrows of a container are not "neighbours"
  assert.equal(ok(core.query(root, { q: "simplify", id: "a/a2" })).neighbours, 1);
  assert.deepEqual(plain(Object.keys(core.buildDiagram(ok(core.query(root, { q: "simplify", id: "c" })).root).BOX).sort()), ["c", "d"]);
  bad(core.query(root, { q: "simplify", id: "zzz" }), /no box "zzz"/);
  bad(core.apply(root, { op: "simplify", id: "a" }), /view command/);
});

test("list boxes: items are a list of names; setDesc item gives one item its own details", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addBox", id: "svc", n: "Service", kind: "list", items: ["start()", "stop()"], col: 30, row: 30, cw: 5, ch: 3 }));
  assert.deepEqual(plain(core.query(root, { q: "box", id: "svc" }).items), ["start()", "stop()"]);
  ok(core.apply(root, { op: "setDesc", id: "svc", d: "the box" }));
  ok(core.apply(root, { op: "setDesc", id: "svc", item: 1, d: "stops it", pts: ["closes sockets"] }));
  const desc = plain(root.DESC.svc); assert.equal(desc.d, "the box"); assert.deepEqual(desc.items, { 1: { d: "stops it", pts: ["closes sockets"] } });
  bad(core.apply(root, { op: "setDesc", id: "svc", item: 5, d: "x" }), /no item 5/);
  ok(core.apply(root, { op: "setDesc", id: "svc", item: 1, d: null, pts: null }));
  assert.ok(!("items" in plain(root.DESC.svc)), "an emptied item leaves no trace");
  bad(core.apply(root, { op: "setBox", id: "svc", items: "nope" }), /list of strings/);
});
