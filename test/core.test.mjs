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

test("wires: address by id or by from/to/nth; one flat list, level is derived", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addWire", from: "a", to: "c", label: "one" }));
  assert.equal(ok(core.apply(root, { op: "addWire", from: "a", to: "c", label: "two" })).nth, 1);
  ok(core.apply(root, { op: "setWire", from: "a", to: "c", nth: 1, style: "f2" }));
  assert.equal(root.W.find(w => w.label === "two").style, "f2");
  ok(core.apply(root, { op: "deleteWire", from: "a", to: "c" }));          // nth 0 = "one"
  assert.deepEqual(plain(root.W.filter(w => w.to === "c" && w.from === "a").map(w => w.label)), ["two"]);
  const r = ok(core.apply(root, { op: "addWire", from: "b/h1", to: "b/h3/w1" }));
  assert.equal(r.level, "b");
  assert.ok(root.W.some(w => w.from === "b/h1" && w.to === "b/h3/w1"), "full paths, in the one list");
  assert.ok(!root.BOX.b.sub.W, "no level holds arrows");
  bad(core.apply(root, { op: "deleteWire", from: "a", to: "g" }), /no wire a -> g/);
});

test("wires are entities with ids: stable, addressable, unique", () => {
  const { core, root } = fresh();
  const a = ok(core.apply(root, { op: "addWire", from: "a", to: "c", label: "x" })), b = ok(core.apply(root, { op: "addWire", from: "a", to: "c", label: "y", id: "mine" }));
  assert.match(a.id, /^w\d+$/); assert.equal(b.id, "mine");
  bad(core.apply(root, { op: "addWire", from: "a", to: "c", id: "mine" }), /already exists/);
  ok(core.apply(root, { op: "setWire", id: "mine", style: "f3" }));
  assert.equal(root.W.find(w => w.id === "mine").style, "f3");
  ok(core.apply(root, { op: "deleteWire", id: a.id }));                 // the other one used to be nth 1: now nth 0, but its id did not change
  assert.equal(root.W.find(w => w.id === "mine").label, "y");
  bad(core.apply(root, { op: "deleteWire", id: "nope" }), /no wire "nope"/);
  bad(core.apply(root, { op: "deleteWire", from: "a" }), /id, or its from and to/);
  assert.ok(ok(core.query(root, { q: "wires" })).wires.some(w => w.id === "mine" && w.level === "" && w.nth === 0));
  assert.equal(new Set(root.W.map(w => w.id)).size, root.W.length, "ids are unique");
});

test("a route remembers its level and is dropped when the ends stop being siblings in it", () => {
  const { core, root } = fresh();
  const good = [[4, 3], [5, 3], [5, 4], [5, 5], [6, 5]];
  const id = ok(core.apply(root, { op: "addWire", from: "a", to: "c", path: good })).id;
  assert.deepEqual(plain(root.W.find(w => w.id === id).route), { path: good, level: "" });
  ok(core.apply(root, { op: "reparentBox", id: "c", parent: "b", col: 1, row: 6 }));
  const w = root.W.find(x => x.id === id);
  assert.equal(w.to, "b/c"); assert.equal(w.route, undefined, "a and b/c are no longer siblings: the route is gone, the arrow stays");
  bad(core.apply(root, { op: "setWire", id, row: 3 }), /same level/);   // a row route needs siblings too
});

test("a model saved with per-level arrows loads as one flat list, routes keep their level", () => {
  const { core } = fresh();
  const G = { cols: 40, rows: 40, cell: 64, gap: 5 }, leaf = (col, row) => ({ n: "x", s: "", cls: "", col, row, cw: 3, ch: 2 });
  const root = core.buildDiagram({ grid: G, boxes: {
    a: { ...leaf(2, 2), sub: { grid: G, boxes: { p: leaf(1, 1), q: leaf(8, 1) }, wires: [{ from: "p", to: "q", label: "in a", path: [[4, 1], [5, 1], [6, 1], [7, 1]] }], zones: [], desc: {}, flows: [] } },
    b: leaf(20, 2) }, wires: [{ from: "a", to: "b", row: 2, label: "top" }, { from: "a/p", to: "b", label: "deep" }], zones: [], desc: {}, flows: [] });
  const w = Object.fromEntries(root.W.map(x => [x.label, x]));
  assert.deepEqual(plain([w["in a"].from, w["in a"].to, w["in a"].route.level]), ["a/p", "a/q", "a"]);
  assert.deepEqual(plain(w.top.route), { level: "", row: 2 }); assert.equal(w.deep.route, undefined);
  assert.equal(new Set(root.W.map(x => x.id)).size, 3, "ids were assigned");
  assert.ok(!root.BOX.a.sub.W, "the sub-canvas holds no arrows");
  const out = core.serializeDiagram(root);
  assert.equal(out.wires.length, 3); assert.ok(!("wires" in out.boxes.a.sub));
  assert.equal(core.hash(core.buildDiagram(out)), core.hash(root), "serialize → build is a fixed point");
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
  assert.equal(root.W.find(w => w.from === "a" && w.to === "c").route, undefined);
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
  assert.ok(root.W.some(w => w.from === "c/h3/w1" && w.to === "c/h3/w2"));   // inner wire follows its boxes
  assert.ok(!root.W.some(w => w.to === "b/h3"));                              // nothing points at the old path any more…
  assert.deepEqual(plain(root.W.filter(w => w.to === "c/h3").map(w => [w.from, w.label])), [["b/h2", "write"]]);   // …the arrow was re-pointed, label kept
  assert.equal(r.rewired, 1);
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

test("a session keeps the open boxes pointing at real boxes and owns undo history", () => {
  const { core, root } = fresh(), S = core.makeSession(root);
  S.histInit();
  bad(S.view({ op: "expand", id: "a" }), /no box "a" with a sub-canvas/);
  ok(S.view({ op: "expand", id: "b" })); ok(S.view({ op: "expand", id: "b/h3" }));
  bad(S.view({ op: "collapse", id: "c" }), /not expanded/);
  assert.equal(S.view({ op: "select", id: "a" }), null);                       // a pure view command is not the session's
  const r = ok(S.apply({ op: "reparentBox", id: "b/h3", parent: "c", col: 1, row: 1 }));
  assert.deepEqual([...S.expanded], ["b", r.fid]);                             // the open set follows the moved box
  assert.equal(S.commit(), true); assert.equal(S.commit(), false);            // nothing changed: no new entry
  ok(S.apply({ op: "deleteBox", id: "b" })); S.commit();
  assert.deepEqual([...S.expanded], [r.fid]);
  assert.deepEqual(plain(S.view({ op: "undo" })), { ok: true, changed: true });
  assert.deepEqual([...S.expanded], ["b", r.fid]);                             // a snapshot restores the open set too
  S.view({ op: "undo" }); assert.equal(S.canUndo(), false);
  assert.deepEqual(plain(S.view({ op: "undo" })), { ok: true, changed: false });
  assert.equal(core.hash(S.root), core.hash(fresh().root));
  assert.deepEqual([...S.expanded], []);                                       // "b/h3" was open only after the first commit's state
});

test("headless replay mirrors the page's undo history", () => {
  const { core, root } = fresh(), s = "S";
  const header = { k: "session", session: s, seq: 0, v: core.VERSION, state: { v: 4, root: core.serializeDiagram(root), expanded: [] } };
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

test("a recording made by the VERSION 1 engine (per-level arrows, no ids) still replays hash for hash", () => {
  const { core } = fresh();
  const lines = fs.readFileSync(path.join(ROOT_DIR, "test/fixtures/v1-recording.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
  assert.equal(lines[0].v, 1);
  assert.ok(lines.some(l => l.cmd && l.cmd.op === "reparentBox"));
  const out = replayHeadless(core, lines);
  assert.equal(out.ok, true, JSON.stringify(out.diverged));
  assert.equal(out.steps, 15);
  // the same steps under a current header are checked against the current hash, which differs from the v1 one
  bad({ ok: !replayHeadless(core, lines.map(l => l.k === "session" ? { ...l, v: core.VERSION } : l)).diverged, error: "diverged" }, /diverged/);
});

test("a self-arrow whose lifeline moves to another level is deleted, not kept without its row", () => {
  const { core } = fresh();
  const root = core.normDiag({ GRID: { cols: 30, rows: 20, cell: 64, gap: 5 } });
  ok(core.apply(root, { op: "addBox", id: "c", kind: "lifeline", col: 1, row: 1, cw: 3, ch: 8 }));
  ok(core.apply(root, { op: "addBox", id: "frame", col: 10, row: 1, cw: 3, ch: 2 }));
  ok(core.apply(root, { op: "addSub", id: "frame" }));
  ok(core.apply(root, { op: "addWire", id: "self", from: "c", to: "c", label: "self()", row: 5 }));
  const r = ok(core.apply(root, { op: "reparentBox", id: "c", parent: "frame", col: 0, row: 0 }));
  assert.equal(r.dropped, 1);
  assert.equal(root.W.length, 0);
  // a self-arrow moved together with its level keeps its row
  ok(core.apply(root, { op: "addWire", id: "inner", from: "frame/c", to: "frame/c", row: 4 }));
  ok(core.apply(root, { op: "reparentBox", id: "frame", parent: "", col: 15, row: 1 }));
  assert.deepEqual(plain(root.W.map(w => [w.id, w.from, w.route && w.route.row])), [["inner", "frame/c", 4]]);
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

test("the router runs headless: every arrow of the sample gets an orthogonal path between its two boxes, at any expansion", () => {
  const { core, root } = fresh();
  for (const q of [{ q: "routes" }, { q: "routes", all: true }]) {
    const r = ok(core.query(root, q)), D = core.display(root, new Set(r.expanded));
    assert.equal(r.warn, 0);
    assert.equal(r.routes.length, q.all ? root.W.length : root.W.filter(w => !w.from.includes("/") && !w.to.includes("/")).length);
    for (const w of plain(r.routes)) {
      w.cells.slice(1).forEach(([c, y], i) => assert.equal(Math.abs(c - w.cells[i][0]) + Math.abs(y - w.cells[i][1]), 1, w.id + " is not orthogonal"));
      assert.ok(core.touches(D.BOX[w.from], ...w.cells[0]) && core.touches(D.BOX[w.to], ...w.cells[w.cells.length - 1]), w.id + " does not join its boxes");
      for (const [c, y] of w.cells) for (const k in D.BOX) { const b = D.BOX[k];
        assert.ok(b._container || !(c >= b.col && c < b.col + b.cw && y >= b.row && y < b.row + b.ch), w.id + " runs through " + k); }
    }
    assert.deepEqual(plain(core.query(root, q).routes), plain(r.routes));   // routing is deterministic
  }
  ok(core.apply(root, { op: "setWire", id: root.W[0].id, tag: "t" }));
  assert.equal(core.query(root, { q: "routes", hidden: ["t"] }).routes.some(w => w.id === root.W[0].id), false);   // a hidden tag is not routed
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
  assert.match(text, /"wires": \[\n {6}\{"id":"w0","from":"a","to":"b"\}\n/);                 // lists are one item per line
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

test("arrows travel across levels: their level is derived, they keep their id when an end is re-parented", () => {
  const { core, root } = fresh();
  ok(core.apply(root, { op: "addBox", parent: "c", id: "x", n: "X", col: 1, row: 1, cw: 3, ch: 2 }));
  const crossId = ok(core.apply(root, { op: "addWire", from: "b/h2", to: "c/x", label: "cross", kind: "dependency" })).id;
  assert.equal(ok(core.apply(root, { op: "addWire", from: "b/h1", to: "b/h3/w2", label: "into" })).level, "b");
  const seen = ex => plain(core.query(root, { q: "layout", expanded: ex }).boxes.map(b => b.fid));
  const shown = (ex, from, to) => seen(ex).includes(from) && seen(ex).includes(to);   // the page draws a wire iff both ends are displayed
  assert.equal(shown([], "b/h2", "c/x"), false); assert.equal(shown(["b"], "b/h2", "c/x"), false); assert.equal(shown(["b", "c"], "b/h2", "c/x"), true);
  assert.equal(shown(["b"], "b/h1", "b/h3/w2"), false); assert.equal(shown(["b", "b/h3"], "b/h1", "b/h3/w2"), true);
  ok(core.apply(root, { op: "reparentBox", id: "c/x", parent: "b", col: 1, row: 6 }));       // x moves next to h2 → the arrow becomes local to b
  const cross = root.W.find(w => w.label === "cross");
  assert.deepEqual(plain([cross.from, cross.to, cross.id === crossId]), ["b/h2", "b/x", true]);
  assert.equal(ok(core.query(root, { q: "wires" })).wires.find(w => w.id === crossId).level, "b", "now drawn in b");
  ok(core.apply(root, { op: "reparentBox", id: "b/h1", parent: "", col: 1, row: 12 }));      // h1 leaves b → its arrow into b/h3 goes up to the root
  assert.deepEqual(plain(root.W.filter(w => w.label === "into").map(w => [w.from, w.to])), [["h1", "b/h3/w2"]]);
  assert.equal(ok(core.query(root, { q: "wires" })).wires.find(w => w.label === "into").level, "", "…and is now drawn at the root");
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
  assert.equal(m.W[0].route, undefined, "its route is dropped: it auto-routes");
  assert.equal(m.W[0].id, r.root.wires[0].id, "it keeps its id");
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

/* ---- specter arrows (list item ends) and arrow details ---- */
const specterFixture = () => {
  const { core } = fresh(), root = core.normDiag({ GRID: { cols: 30, rows: 14, cell: 64, gap: 5 } });
  ok(core.apply(root, { op: "addBox", id: "svc", n: "Service", kind: "list", items: ["start()", "stop()", "status()"], col: 1, row: 1, cw: 5, ch: 4 }));
  ok(core.apply(root, { op: "addBox", id: "repo", n: "Repo", kind: "list", items: ["save()", "load()"], col: 16, row: 1, cw: 5, ch: 4 }));
  ok(core.apply(root, { op: "addBox", id: "db", n: "DB", col: 16, row: 8, cw: 4, ch: 2 }));
  return { core, root };
};
test("specter arrows: an end on a list item; validated; deleted when the item goes", () => {
  const { core, root } = specterFixture();
  ok(core.apply(root, { op: "addWire", id: "s1", from: "svc", fromItem: 0, to: "repo", toItem: 1, label: "load()" }));
  ok(core.apply(root, { op: "addWire", id: "s2", from: "svc", fromItem: 2, to: "db" }));
  ok(core.apply(root, { op: "addWire", id: "s3", from: "svc", fromItem: 2, to: "svc", toItem: 0 }));   // two items of one box
  ok(core.apply(root, { op: "addWire", id: "n1", from: "svc", to: "db" }));                            // a normal arrow beside them
  bad(core.apply(root, { op: "addWire", from: "db", fromItem: 0, to: "svc" }), /"db" is not a list box/);
  bad(core.apply(root, { op: "addWire", from: "svc", fromItem: 3, to: "db" }), /"svc" has no item 3/);
  bad(core.apply(root, { op: "addWire", from: "svc", fromItem: 0, to: "db", path: [[6, 1]] }), /always auto-routed/);
  bad(core.apply(root, { op: "addWire", from: "svc", fromItem: 0, to: "svc" }), /two different items/);
  bad(core.apply(root, { op: "addWire", from: "svc", fromItem: 1, to: "svc", toItem: 1 }), /two different items/);
  assert.deepEqual(plain(root.W.map(w => core.isSpecter(w))), [true, true, true, false]);
  ok(core.apply(root, { op: "setWire", id: "n1", fromItem: 1 }));   // a normal arrow can become a specter…
  ok(core.apply(root, { op: "setWire", id: "n1", fromItem: null })); // …and back
  assert.equal(root.W.find(w => w.id === "n1").fromItem, undefined);
  // fewer items: the specters of the lost item go, the others stay
  const r = ok(core.apply(root, { op: "setBox", id: "svc", items: ["start()", "stop()"] }));
  assert.equal(r.dropped, 2);
  assert.deepEqual(plain(root.W.map(w => w.id)), ["s1", "n1"]);
  ok(core.apply(root, { op: "setBox", id: "repo", kind: "box" }));   // no longer a list box: its items' specters go too
  assert.deepEqual(plain(root.W.map(w => w.id)), ["n1"]);
});
test("specter arrows are routed apart: they leave from the item's right, take no lanes from normal arrows and are not blocked by them", () => {
  const { core, root } = specterFixture();
  for (let i = 0; i < 6; i++) ok(core.apply(root, { op: "addWire", from: "svc", to: "repo", label: "n" + i }));   // a crowded corridor of normal arrows
  const before = plain(core.query(root, { q: "routes" }).routes);
  ok(core.apply(root, { op: "addWire", id: "s1", from: "svc", fromItem: 1, to: "repo", toItem: 0 }));
  ok(core.apply(root, { op: "addWire", id: "s2", from: "svc", fromItem: 1, to: "db" }));
  const all = plain(core.query(root, { q: "routes", specters: true }).routes);
  assert.deepEqual(all.filter(r => !r.specter), before, "the normal arrows route exactly as without the specters");
  const s1 = all.find(r => r.id === "s1"), B = root.BOX;
  assert.deepEqual(s1.cells[0], [B.svc.col + B.svc.cw, core.itemRow(B.svc, 1, root.GRID)], "leaves from the right, level with its item");
  assert.deepEqual(s1.cells[s1.cells.length - 1], [B.repo.col + B.repo.cw, core.itemRow(B.repo, 0, root.GRID)], "arrives at the right of the target item");
  assert.deepEqual([s1.fromSide, s1.toSide], ["r", "r"]);
  // not blocked by normal arrows: the same specters route the same with no normal arrow at all
  const bare = plain(root); bare.W = bare.W.filter(w => core.isSpecter(w));
  const alone = plain(core.query(core.buildDiagram(core.serializeDiagram(bare)), { q: "routes", specters: true }).routes);
  assert.deepEqual(alone, all.filter(r => r.specter));
  // as the page does it: only the selected item's specters, on their own router
  const D = core.display(root, new Set());
  assert.deepEqual(plain(core.specterRoutes(D, "svc", 1).map(r => r.w.id)), ["s1", "s2"]);
  assert.deepEqual(plain(core.specterRoutes(D, "svc", 0).map(r => r.w.id)), []);
  assert.deepEqual(plain(core.specterRoutes(D, "repo", 0).map(r => r.w.id)), ["s1"]);   // either end's item shows it

  // the target item's right side is off the grid: it still routes, to another side of the box (no red line)
  const edge = specterFixture(); ok(edge.core.apply(edge.root, { op: "moveBox", id: "repo", col: 25, row: 1 }));
  ok(edge.core.apply(edge.root, { op: "addWire", id: "e", from: "svc", fromItem: 0, to: "repo", toItem: 0 }));
  const e = plain(edge.core.query(edge.root, { q: "routes", specters: true }).routes.find(r => r.id === "e"));
  assert.equal(e.warn, false); assert.equal(e.fromSide, "r"); assert.notEqual(e.toSide, "r");
});
test("an arrow has its own details: setDesc wire; they travel with the arrow and go with it", () => {
  const { core, root } = specterFixture();
  ok(core.apply(root, { op: "addWire", id: "a", from: "svc", to: "db", label: "reads" }));
  ok(core.apply(root, { op: "setDesc", wire: "a", cat: "query", d: "Reads the rows.", pts: ["cached"] }));
  bad(core.apply(root, { op: "setDesc", wire: "a", id: "svc", d: "x" }), /not both/);
  bad(core.apply(root, { op: "setDesc", d: "x" }), /give id .* or wire/);
  bad(core.apply(root, { op: "setDesc", wire: "nope", d: "x" }), /no wire "nope"/);
  const w = () => root.W.find(x => x.id === "a");
  assert.deepEqual(plain(w().desc), { cat: "query", d: "Reads the rows.", pts: ["cached"] });
  ok(core.apply(root, { op: "setWire", id: "a", label: "loads" }));                   // other edits keep it
  ok(core.apply(root, { op: "setDesc", wire: "a", pts: null }));
  assert.deepEqual(plain(w().desc), { cat: "query", d: "Reads the rows." });
  assert.deepEqual(plain(core.unknownFields(root)), { box: [], wire: [] });
  const again = core.buildDiagram(core.serializeDiagram(root));                     // saved and loaded
  assert.deepEqual(plain(again.W[0].desc), plain(w().desc));
  assert.deepEqual(plain(core.query(root, { q: "simplify", id: "db" }).root.wires[0].desc), plain(w().desc));
  ok(core.apply(root, { op: "setDesc", wire: "a", cat: null, d: null }));
  assert.equal(w().desc, undefined);
});
