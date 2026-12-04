// Page tests in real headless Chrome: every UI action goes through dispatch, is recorded to disk by the
// server, can be driven live by an agent, and the recording replays to the identical model.
// Run: node --test test/        (skipped when no Chrome/Chromium is found; set CHROME=/path to override)
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer, loadCore, parseLog, replayHeadless } from "../daigram.mjs";
import { haveChrome, launchChrome, openPage } from "./cdp.mjs";

const ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const opts = { skip: !haveChrome && "no Chrome found", concurrency: false };
let dir, srv, chrome, page;
const lastCmd = () => page.eval(`(()=>{const l=daigram.log().filter(e=>e.k==="cmd");return l[l.length-1]})()`);
const lastCmdOf = pg => pg.eval(`(()=>{const l=daigram.log().filter(e=>e.k==="cmd");return l[l.length-1]})()`);
const cmdOps = () => page.eval(`daigram.log().filter(e=>e.k==="cmd").map(e=>e.cmd.op)`);
const box = fid => page.eval(`daigram.query({q:"box",id:${JSON.stringify(fid)}})`);
const click = id => page.eval(`document.getElementById(${JSON.stringify(id)}).click()`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  if (!haveChrome) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dg-page-"));
  fs.copyFileSync(path.join(ROOT_DIR, "diagram-template.html"), path.join(dir, "t.html"));
  fs.copyFileSync(path.join(ROOT_DIR, "examples", "uml-showcase.html"), path.join(dir, "uml.html"));
  srv = await startServer({ dir, port: 0, quiet: true });
  chrome = await launchChrome();
  page = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await page.waitFor(`window.daigram && daigram.query({q:"view"}).recording.sink==="server"`);
});
after(async () => { if (page) await page.close(); if (chrome) await chrome.close(); if (srv) await srv.close(); });

test("boots recording to the server, with a session header carrying the start state", opts, async () => {
  const v = await page.eval(`daigram.query({q:"view"})`);
  assert.equal(v.recording.on, true);
  assert.match(v.recording.file, /recordings\/t\/.*\.jsonl$/);
  assert.equal(await page.eval(`daigram.log().find(e=>e.k==="session").state.v`), 4);
  assert.match(await page.eval(`document.getElementById("recStatus").textContent`), /→ file/);
  assert.equal(await page.eval(`!!document.getElementById("btnRec")`), false);   // no pause button: everything is recorded
});

test("toolbar buttons go through dispatch", opts, async () => {
  const expect = [["btnEdit", "setMode"], ["btnZoomIn", "zoom"], ["btnZoomOut", "zoom"], ["btnFit", "fit"], ["btnFit", "fit"],
    ["btnInfo", "info"], ["btnInfo", "info"], ["btnSave", "save"], ["btnEdit", "setMode"]];
  for (const [id, op] of expect) { await click(id); assert.equal((await lastCmd()).cmd.op, op, id); }
  await page.eval(`document.querySelector(".d-close").click()`); assert.equal((await lastCmd()).cmd.op, "details");
  await page.eval(`document.querySelector(".d-reopen").click()`); assert.equal((await lastCmd()).cmd.open, true);
  await page.eval(`document.querySelector(".flowbtn").click()`); assert.equal((await lastCmd()).cmd.op, "showFlow");
  await page.eval(`[...document.querySelectorAll(".toolbar button")].find(b=>b.textContent.includes("Expand all")).click()`);
  assert.equal((await lastCmd()).cmd.op, "expandAll");
  await page.eval(`[...document.querySelectorAll(".toolbar button")].find(b=>b.textContent.includes("Collapse all")).click()`);
  assert.equal((await lastCmd()).cmd.op, "collapseAll");
  await page.eval(`document.getElementById("box-b").querySelector(".boxexp").click()`); assert.deepEqual((await lastCmd()).cmd, { op: "expand", id: "b" });
  await page.eval(`document.getElementById("box-b").querySelector(".boxexp").click()`); assert.deepEqual((await lastCmd()).cmd, { op: "collapse", id: "b" });
});

test("tag bar: one checkbox per arrow tag hides / shows those arrows", opts, async () => {
  const wires = () => page.eval(`document.querySelectorAll("path.wire").length`);
  assert.equal(await page.eval(`document.querySelector(".tagdd").style.display`), "none", "no tags, no bar");
  const w = await page.eval(`ROOT.W.map(x=>[x.from,x.to])`);
  assert.ok(w.length >= 2, "the template has at least two arrows");
  await page.eval(`dispatch({op:"setWire",from:${JSON.stringify(w[0][0])},to:${JSON.stringify(w[0][1])},tag:"alpha"},{src:"api"});
    dispatch({op:"setWire",from:${JSON.stringify(w[1][0])},to:${JSON.stringify(w[1][1])},tag:"beta"},{src:"api"})`);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".tagdd input")].map(i=>i.dataset.tag)`), ["alpha", "beta"]);
  // the list is a dropdown: closed until the button is clicked, each row shows a sample of the arrow
  assert.equal(await page.eval(`getComputedStyle(document.querySelector(".tagpanel")).display`), "none");
  await page.eval(`document.querySelector(".tagbtn").click()`);
  assert.equal(await page.eval(`getComputedStyle(document.querySelector(".tagpanel")).display`), "block");
  assert.equal(await page.eval(`document.querySelectorAll(".tagpanel label svg.tagsample path.wire").length`), 2, "one sample arrow per tag here");
  assert.ok(await page.eval(`document.querySelector(".tagpanel label svg path").getAttribute("d")`));
  const before = await wires();
  await page.eval(`document.querySelector('.tagdd input[data-tag="alpha"]').click()`);
  assert.deepEqual((await lastCmd()).cmd, { op: "showTag", tag: "alpha", on: false });
  assert.ok(await wires() < before, "unchecking hides the tagged arrow");
  assert.deepEqual(await page.eval(`daigram.query({q:"view"}).hiddenTags`), ["alpha"]);
  assert.equal(await page.eval(`document.querySelector('.tagdd input[data-tag="alpha"]').checked`), false);
  await page.eval(`document.querySelector('.tagdd input[data-tag="alpha"]').click()`);
  assert.equal(await wires(), before, "checking brings it back");
  await page.eval(`dispatch({op:"setWire",from:${JSON.stringify(w[0][0])},to:${JSON.stringify(w[0][1])},tag:null},{src:"api"});
    dispatch({op:"setWire",from:${JSON.stringify(w[1][0])},to:${JSON.stringify(w[1][1])},tag:null},{src:"api"})`);
  assert.equal(await page.eval(`document.querySelector(".tagdd").style.display`), "none");
  await page.eval(`document.body.click()`);
});

test("edit gestures (real pointer drags) become model commands", opts, async () => {
  await click("btnEdit");                                     // edit mode, select tool
  const cell = await page.eval(`DISP.GRID.cell*zoom`);
  const before = await box("a");
  const [x, y] = await page.center("a");
  await page.drag(x, y, x + cell, y + cell);                  // move a by +1,+1
  const mv = await lastCmd();
  assert.deepEqual(mv.cmd, { op: "moveBox", id: "a", col: before.col + 1, row: before.row + 1 });
  assert.equal(mv.ok, true);
  assert.equal((await box("a")).col, before.col + 1);

  await page.eval(`document.querySelector('.tool[data-tool="arrow"]').click()`);
  const [ax, ay] = await page.center("a"), [ex, ey] = await page.center("e");
  await page.drag(ax, ay, ex, ey);                            // draw an arrow a → e
  assert.deepEqual((await lastCmd()).cmd, { op: "addWire", from: "a", to: "e" });

  await page.eval(`document.querySelector('.tool[data-tool="box"]').click()`);
  const sx = await page.eval(`(()=>{const r=stage.getBoundingClientRect();return [r.left+(14.5*DISP.GRID.cell)*zoom, r.top+(9.5*DISP.GRID.cell)*zoom]})()`);
  await page.drag(sx[0], sx[1], sx[0] + cell, sx[1]);          // + Box: 2x1 at col 14 row 9
  const add = await lastCmd();
  assert.equal(add.cmd.op === "select" ? (await page.eval(`daigram.log().filter(e=>e.k==="cmd").slice(-2)[0].cmd.op`)) : add.cmd.op, "addBox");
  assert.ok(await page.eval(`!!ROOT.BOX.n0 && ROOT.BOX.n0.col===14 && ROOT.BOX.n0.cw===2`));

  await page.eval(`document.querySelector('.tool[data-tool="del"]').click()`);
  const [nx, ny] = await page.center("n0");
  await page.mouse("mousePressed", nx, ny); await page.mouse("mouseReleased", nx, ny, 0); await sleep(50);
  assert.deepEqual((await lastCmd()).cmd, { op: "deleteBox", id: "n0" });
  await page.eval(`document.querySelector('.tool[data-tool="select"]').click()`);
});

test("editing inside an expanded container writes base (level-local) coordinates", opts, async () => {
  await page.eval(`daigram.dispatch({op:"expand",id:"b"})`);
  const base = await box("b/h1"), cell = await page.eval(`DISP.GRID.cell*zoom`);
  const [x, y] = await page.center("b/h1");
  await page.drag(x, y, x, y + cell);                         // one row down, inside b
  const mv = await lastCmd();
  assert.deepEqual(mv.cmd, { op: "moveBox", id: "b/h1", col: base.col, row: base.row + 1 });
  assert.equal((await box("b/h1")).row, base.row + 1);
  await click("btnUndo");                                     // undo through the button
  assert.equal((await lastCmd()).cmd.op, "undo");
  assert.equal((await box("b/h1")).row, base.row);
  await click("btnEdit");
});

test("resize lever, detail-pane rename and drag-to-reparent are commands too", opts, async () => {
  await click("btnEdit");
  const cell = await page.eval(`DISP.GRID.cell*zoom`), g0 = await box("g");
  const [x, y] = await page.center("g");
  await page.mouse("mousePressed", x, y); await page.mouse("mouseReleased", x, y, 0);   // select g → levers
  const se = await page.eval(`(()=>{const r=document.querySelector(".lever.se").getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
  await page.drag(se[0], se[1], se[0] + cell, se[1]);
  assert.deepEqual((await lastCmd()).cmd, { op: "resizeBox", id: "g", col: g0.col, row: g0.row, cw: g0.cw + 1, ch: g0.ch });

  await page.eval(`(()=>{const f=document.getElementById("ef-n");f.value="Renamed G";f.dispatchEvent(new Event("input"));f.dispatchEvent(new Event("change"))})()`);
  assert.deepEqual((await lastCmd()).cmd, { op: "setBox", id: "g", n: "Renamed G" });
  assert.equal((await box("g")).n, "Renamed G");
  await page.eval(`(()=>{const k=document.getElementById("ef-kind");k.value="usecase";k.dispatchEvent(new Event("change"))})()`);
  assert.deepEqual((await lastCmd()).cmd, { op: "setBox", id: "g", kind: "usecase" });
  assert.equal(await page.eval(`document.getElementById("box-g").classList.contains("shaped")`), true);
  await page.eval(`(()=>{const k=document.getElementById("ef-kind");k.value="box";k.dispatchEvent(new Event("change"))})()`);
  assert.equal((await box("g")).kind, undefined);

  await page.eval(`daigram.dispatch({op:"expand",id:"b"})`);
  await page.eval(`daigram.dispatch({op:"fit",on:true})`);   // the reflow pushes c below the viewport — fit everything on screen
  const tgt = await page.eval(`(()=>{const h=DISP.BOX["b/h1"],s=stage.getBoundingClientRect(),c=DISP.GRID.cell*zoom;return [s.left+(h._ox+4+.5)*c, s.top+(h._oy+5+.5)*c]})()`);
  const [cx, cy] = await page.center("c");
  await page.drag(cx, cy, tgt[0], tgt[1], 12);                // drop c into b's sub-canvas at local (4,5), a free spot inside its shown area
  assert.deepEqual((await lastCmd()).cmd, { op: "reparentBox", id: "c", parent: "b", col: 4, row: 5 });
  assert.equal(await page.eval(`!!ROOT.BOX.b.sub.BOX.c && !ROOT.BOX.c`), true);
  assert.equal(await page.eval(`!!document.getElementById("box-b/c")`), true);
  await click("btnUndo");
  assert.equal(await page.eval(`!!ROOT.BOX.c`), true);
  await page.eval(`daigram.dispatch({op:"collapse",id:"b"})`);
  await page.eval(`daigram.dispatch({op:"fit",on:false})`);
  await click("btnEdit");
});

test("expanding everything: no overlaps, no red arrows; collapsing restores the exact layout", opts, async () => {
  const before = await page.eval(`JSON.stringify(daigram.query({q:"view"}).boxes)`);
  await page.eval(`daigram.dispatch({op:"expandAll"})`);
  const v = await page.eval(`daigram.query({q:"view"})`);
  assert.equal(v.warnWires, 0);
  assert.deepEqual(await page.eval(`DaigramCore.layoutOverlaps(Object.entries(DISP.BOX).map(([fid,b])=>({fid,col:b.col,row:b.row,cw:b.cw,ch:b.ch})))`), []);
  await page.eval(`daigram.dispatch({op:"collapseAll"})`);
  assert.equal(await page.eval(`JSON.stringify(daigram.query({q:"view"}).boxes)`), before);
});

test("an agent drives the open page through the server (live link)", opts, async () => {
  const send = body => fetch(`http://127.0.0.1:${srv.port}/api/cmd`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json());
  const r = await send({ cmds: [{ op: "addBox", id: "agent", n: "From agent", col: 14, row: 9, cw: 3, ch: 2 }, { op: "addWire", from: "agent", to: "g", label: "live" }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await page.eval(`!!document.getElementById("box-agent")`), true);
  assert.equal((await lastCmd()).src, "agent");
  const bad = await send({ cmd: { op: "addBox", col: 14, row: 9, cw: 1, ch: 1 } });
  assert.equal(bad.ok, false); assert.match(bad.error, /overlap box "agent"/);
  const v = await send({ query: { q: "view" } });
  assert.equal(v.ok, true); assert.equal(v.warnWires, 0);
});

test("the recording on disk replays to the identical model (in a fresh page and headless)", opts, async () => {
  await page.eval(`recFlush()`); await sleep(300);
  const file = await page.eval(`daigram.query({q:"view"}).recording.file`);
  const text = fs.readFileSync(file, "utf8"), lines = parseLog(text);
  const cmds = lines.filter(l => l.k === "cmd"), final = await page.eval(`DaigramCore.hash(ROOT)`);
  assert.ok(cmds.length > 20, "recorded " + cmds.length + " commands");
  assert.equal(cmds[cmds.length - 1].h, final);

  const p2 = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p2.waitFor(`window.daigram`);
  const out = await p2.eval(`daigram.replay(${JSON.stringify(text)})`);
  assert.equal(out.ok, true, JSON.stringify(out.diverged));
  assert.equal(out.hash, final);
  await p2.close();

  const hl = replayHeadless(loadCore(), lines);
  assert.equal(hl.ok, true, JSON.stringify(hl.diverged));
  assert.equal(hl.hash, final);
});

test("tag filtering is recorded and replays (live page and headless)", opts, async () => {
  const p4 = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p4.waitFor(`window.daigram && daigram.query({q:"view"}).recording.sink==="server"`);
  const w = await p4.eval(`ROOT.W[0]`);
  await p4.eval(`daigram.dispatch({op:"setWire",from:${JSON.stringify(w.from)},to:${JSON.stringify(w.to)},tag:"calls"})`);
  assert.deepEqual(await p4.eval(`daigram.query({q:"tags"}).tags`), { calls: 1 });
  assert.deepEqual(await p4.eval(`daigram.dispatch({op:"showTag",tag:"calls",on:false}).ok`), true, "an agent can switch a tag off through the API");
  await p4.eval(`recFlush()`); await sleep(300);
  const file = await p4.eval(`daigram.query({q:"view"}).recording.file`);
  const text = fs.readFileSync(file, "utf8"), lines = parseLog(text);
  assert.ok(lines.some(l => l.k === "cmd" && l.cmd.op === "showTag" && l.cmd.tag === "calls" && l.cmd.on === false), "showTag is in the recording");
  const p5 = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p5.waitFor(`window.daigram`);
  const out = await p5.eval(`daigram.replay(${JSON.stringify(text)})`);
  assert.equal(out.ok, true, JSON.stringify(out.diverged));
  assert.deepEqual(await p5.eval(`daigram.query({q:"view"}).hiddenTags`), ["calls"], "the replay hides the tag again");
  assert.equal(await p5.eval(`document.querySelector('.tagdd input[data-tag="calls"]').checked`), false);
  await p4.close(); await p5.close();
  assert.equal(replayHeadless(loadCore(), lines).ok, true);
});

test("simplify: a closable window with a small copy of the page; recorded and replayable", opts, async () => {
  const p6 = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p6.waitFor(`window.daigram && daigram.query({q:"view"}).recording.sink==="server"`);
  assert.equal(await p6.eval(`getComputedStyle(document.querySelector('#box-b .boxsimp')).display`), "flex", "boxes with arrows have the button");
  await p6.eval(`document.querySelector('#box-b .boxsimp').click()`);
  assert.deepEqual((await lastCmdOf(p6)).cmd, { op: "simplify", id: "b" });
  assert.deepEqual(await p6.eval(`daigram.query({q:"view"}).simplified`), ["b"]);
  await p6.waitFor(`document.querySelector(".simframe").contentDocument.querySelectorAll(".box").length>=5`);
  const inner = await p6.eval(`(()=>{const d=document.querySelector(".simframe").contentDocument; return {embed:d.body.classList.contains("embed"), boxes:[...d.querySelectorAll(".box")].map(b=>b.dataset.id).sort(), rec:d.defaultView.daigram.query({q:"view"}).recording.sink, title:d.title}})()`);
  assert.equal(inner.embed, true);
  assert.deepEqual(inner.boxes, ["a", "b", "c", "d", "e"], "b and the five boxes it is wired to, minus itself twice: a e d c + b");
  assert.equal(inner.rec, "pending", "the inside never starts recording to disk");
  assert.match(inner.title, /Simplified · /);
  assert.equal(await p6.eval(`document.querySelector(".simtitle").textContent`).then(x => /Simplified/.test(x)), true);
  // once per box; unknown boxes are refused; the × closes it (a recorded command)
  assert.equal((await p6.eval(`daigram.dispatch({op:"simplify",id:"b"}).ok`)), true);
  assert.equal(await p6.eval(`document.querySelectorAll(".simwin").length`), 1);
  assert.equal(await p6.eval(`daigram.dispatch({op:"simplify",id:"nope"}).ok`), false);
  await p6.eval(`recFlush()`); await sleep(300);
  const text = fs.readFileSync(await p6.eval(`daigram.query({q:"view"}).recording.file`), "utf8");
  assert.ok(parseLog(text).some(l => l.k === "cmd" && l.cmd.op === "simplify" && l.cmd.id === "b"), "simplify is in the recording");
  await p6.eval(`document.querySelector(".simclose").click()`);
  assert.deepEqual((await lastCmdOf(p6)).cmd, { op: "closeSimplify", id: "b" });
  assert.equal(await p6.eval(`document.querySelectorAll(".simwin").length`), 0);
  assert.equal(await p6.eval(`daigram.dispatch({op:"closeSimplify",id:"b"}).ok`), false, "nothing left to close");
  // a replay of that session opens the window again, a later closeSimplify (no id) closes all
  const p7 = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p7.waitFor(`window.daigram`);
  const out = await p7.eval(`daigram.replay(${JSON.stringify(text)})`);
  assert.equal(out.ok, true, JSON.stringify(out.diverged));
  assert.deepEqual(await p7.eval(`daigram.query({q:"view"}).simplified`), ["b"], "the replay opened it again");
  assert.deepEqual(await p7.eval(`daigram.dispatch({op:"closeSimplify"})`), { ok: true, closed: 1 });
  await p6.close(); await p7.close();
});

test("crc card: two columns while collapsed, its sub-canvas when expanded", opts, async () => {
  const p8 = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p8.waitFor(`window.daigram`);
  await p8.eval(`daigram.dispatch({op:"addBox",id:"card",n:"Stream",kind:"crc",resp:["opens sockets","reconnects"],collab:["Listener"],col:40,row:2,cw:9,ch:3})`);
  await p8.eval(`daigram.dispatch({op:"setBox",id:"card",collab:["HttpClient (ext), WebSocket (ext)",""]})`);
  const card = await p8.eval(`(()=>{const e=document.getElementById("box-card"), c=e.querySelector(".crc"); return {cls:e.className, heads:[...c.querySelectorAll(".ch")].map(x=>x.textContent),
    rows:[...c.querySelectorAll(".r")].map(r=>[r.textContent, [...r.nextElementSibling.children].map(x=>x.textContent)]),
    sameLine:[...c.querySelectorAll(".r")].every(r=>Math.abs(r.getBoundingClientRect().top-r.nextElementSibling.getBoundingClientRect().top)<1),
    bullet:getComputedStyle(c.querySelector(".c>div"),"::before").content, shown:getComputedStyle(c).display}})()`);
  assert.match(card.cls, /k-crc/);
  assert.deepEqual(card.heads, ["Responsibilities", "Collaborators"]);
  assert.deepEqual(card.rows, [["opens sockets", ["HttpClient (ext)", "WebSocket (ext)"]], ["reconnects", []]], "collab[i] sits next to resp[i], one bulleted line per collaborator");
  assert.ok(card.sameLine, "each responsibility starts on the same line as its collaborators");
  assert.match(card.bullet, /•/);
  assert.equal(card.shown, "grid");
  await p8.eval(`daigram.dispatch({op:"setBox",id:"card",resp:null,collab:null})`);
  assert.deepEqual(await p8.eval(`[...document.querySelectorAll("#box-card .crc .r")].map(x=>x.textContent)`), ["—"], "an empty card shows a dash");
  await p8.eval(`daigram.dispatch({op:"addBox",parent:"card",id:"f",n:"field",col:0,row:0,cw:2,ch:1}); daigram.dispatch({op:"expand",id:"card"})`);
  assert.equal(await p8.eval(`getComputedStyle(document.querySelector("#box-card .crc")).display`), "none", "expanded: the card body gives way to the members");
  await p8.close();
});

test("list box: items are left-aligned lines; clicking one shows that item's details, not the box's", opts, async () => {
  const p = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p.waitFor(`window.daigram`);
  const res = await p.eval(`JSON.stringify(daigram.dispatch({op:"addBox",id:"svc",n:"Service",kind:"list",items:["start()","stop()"],col:52,row:2,cw:6,ch:3}))`); assert.match(res, /"ok":true/, res);
  await p.eval(`daigram.dispatch({op:"setDesc",id:"svc",d:"BOXDESC"}); daigram.dispatch({op:"setDesc",id:"svc",item:1,d:"STOPDESC"})`);
  const r = await p.eval(`(()=>{const e=document.getElementById("box-svc"), its=[...e.querySelectorAll(".it")]; return {cls:e.className, items:its.map(x=>x.textContent),
    align:getComputedStyle(its[0]).textAlign, left:its[0].getBoundingClientRect().left-e.getBoundingClientRect().left}})()`);
  assert.match(r.cls, /k-list/); assert.deepEqual(r.items, ["start()", "stop()"]);
  assert.ok(r.left < 30, "items sit at the left edge, indented a little");
  await p.eval(`document.querySelectorAll("#box-svc .it")[1].click()`);
  const d = await p.eval(`({title:document.getElementById("d-title").textContent, lead:document.getElementById("d-lead").textContent, body:document.getElementById("d-body").textContent,
    on:[...document.querySelectorAll("#box-svc .it")].map(x=>x.classList.contains("on"))})`);
  assert.equal(d.title, "stop()"); assert.equal(d.lead, "Service"); assert.match(d.body, /STOPDESC/); assert.deepEqual(d.on, [false, true]);
  await p.eval(`document.getElementById("box-svc").click()`);
  const b = await p.eval(`({title:document.getElementById("d-title").textContent, body:document.getElementById("d-body").textContent})`);
  assert.equal(b.title, "Service"); assert.match(b.body, /BOXDESC/);
  await p.close();
});

test("specter arrows: hidden until their list item is pressed; arrows are selectable and show their details; drawn from an item in edit mode", opts, async () => {
  const p = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1800, height: 1300, deviceScaleFactor: 1, mobile: false });
  await p.waitFor(`window.daigram`);
  const res = await p.eval(`daigram.batch([{op:"collapseAll"},
    {op:"addBox",id:"lsA",n:"A",kind:"list",items:["one()","two()","three()"],col:52,row:44,cw:5,ch:3},
    {op:"addBox",id:"lsB",n:"B",kind:"list",items:["x()","y()"],col:62,row:44,cw:5,ch:3},{op:"growGrid",right:4},
    {op:"addWire",id:"sp1",from:"lsA",fromItem:0,to:"lsB",toItem:1,label:"SP1",tag:"spec"},
    {op:"addWire",id:"sp2",from:"lsA",fromItem:2,to:"lsA",toItem:1,label:"SP2"},
    {op:"addWire",id:"nw",from:"lsA",to:"lsB",label:"NORMAL"},
    {op:"setDesc",wire:"sp1",cat:"specter",d:"SPECDESC"},{op:"setDesc",wire:"nw",d:"NORMDESC"}])`);
  assert.equal(res.ok, true, JSON.stringify(res));
  const st = () => p.eval(`({spec:specNodes.map(n=>n.id).sort(), normal:wireNodes.map(n=>n.id).filter(i=>/^(sp1|sp2|nw)$/.test(i)),
    has:[...document.querySelectorAll("#box-lsB .it")].map(x=>x.classList.contains("has")), title:document.getElementById("d-title").textContent,
    lead:document.getElementById("d-lead").textContent, body:document.getElementById("d-body").textContent})`);
  let s = await st();
  assert.deepEqual([s.spec, s.normal], [[], ["nw"]], "specters are not drawn with the normal arrows");
  assert.deepEqual(s.has, [false, true], "the dot lights up on items that have specters (either end)");
  await p.eval(`daigram.dispatch({op:"details",open:false}); stageWrap.scrollLeft=boxEls.lsA.offsetLeft*zoom-200; stageWrap.scrollTop=boxEls.lsA.offsetTop*zoom-300`);   // both lists in view, clear of the details pane
  // hovering an item previews its details but shows no specter
  const itemPt = i => p.eval(`(()=>{const r=document.querySelectorAll("#box-lsA .it")[${i}].getBoundingClientRect();return [r.left+20,r.top+r.height/2]})()`);
  const [hx, hy] = await itemPt(0); await p.mouse("mouseMoved", hx, hy - 30, 0); await p.mouse("mouseMoved", hx, hy, 0);   // into the box over its title, then onto the line
  s = await st(); assert.equal(s.title, "one()"); assert.deepEqual(s.spec, []);
  // pressing it pins it and shows its specters; they start at the item's dot
  await p.mouse("mousePressed", hx, hy); await p.mouse("mouseReleased", hx, hy, 0);
  s = await st(); assert.deepEqual(s.spec, ["sp1"]);
  const geo = await p.eval(`(()=>{const d=specNodes[0].path.getAttribute("d").match(/-?[\\d.]+/g).map(Number), dot=dotAt("lsA",0), z=dotAt("lsB",1); return {start:[d[0],d[1]], end:d.slice(-2), dot, z}})()`);
  assert.deepEqual(geo.start.map(Math.round), geo.dot.map(Math.round), "leaves from the dot of its item");
  assert.deepEqual(geo.end.map(Math.round), geo.z.map(Math.round), "arrives at the dot of the target item");
  const last = () => p.eval(`(()=>{const l=daigram.log().filter(e=>e.k==="cmd");return l[l.length-1].cmd})()`);
  assert.deepEqual(await last(), { op: "select", id: "lsA", item: 0 });
  await p.eval(`daigram.dispatch({op:"select",id:"lsA",item:2})`);
  assert.deepEqual((await st()).spec, ["sp2"], "two items of one box: a bracket");
  // clicking a shown specter selects the ARROW (recorded): its details, it stays drawn
  await p.eval(`daigram.dispatch({op:"select",id:"lsA",item:0})`);
  const mid = await p.eval(`(()=>{const h=[...document.querySelectorAll("#specters path.hit")].find(h=>h.dataset.wid==="sp1"), q=h.getPointAtLength(h.getTotalLength()/2), s=stage.getBoundingClientRect(); return [s.left+q.x*zoom, s.top+q.y*zoom]})()`);
  await p.mouse("mouseMoved", mid[0], mid[1], 0); await p.mouse("mousePressed", mid[0], mid[1]); await p.mouse("mouseReleased", mid[0], mid[1], 0);
  assert.deepEqual(await last(), { op: "select", wire: "sp1" });
  s = await st(); assert.deepEqual(s.spec, ["sp1"]); assert.equal(s.title, "SP1"); assert.equal(s.lead, "A · one() → B · y()"); assert.match(s.body, /SPECDESC/);
  // a normal arrow too
  const nmid = await p.eval(`(()=>{const h=[...document.querySelectorAll("#wires path.hit")].find(h=>h.dataset.wid==="nw"), q=h.getPointAtLength(h.getTotalLength()/2), s=stage.getBoundingClientRect(); return [s.left+q.x*zoom, s.top+q.y*zoom]})()`);
  await p.mouse("mouseMoved", nmid[0], nmid[1], 0); await p.mouse("mousePressed", nmid[0], nmid[1]); await p.mouse("mouseReleased", nmid[0], nmid[1], 0);
  assert.deepEqual(await last(), { op: "select", wire: "nw" });
  s = await st(); assert.deepEqual(s.spec, []); assert.equal(s.title, "NORMAL"); assert.match(s.body, /NORMDESC/);
  // a hidden tag hides the specter
  await p.eval(`daigram.dispatch({op:"showTag",tag:"spec",on:false}); daigram.dispatch({op:"select",id:"lsA",item:0})`);
  assert.deepEqual((await st()).spec, []);
  await p.eval(`daigram.dispatch({op:"showTag",tag:"spec",on:true}); daigram.dispatch({op:"select",id:null})`);
  // edit mode, arrow tool: a drag from an item's line to another list's item line adds a specter (one recorded command)
  await p.eval(`daigram.dispatch({op:"setMode",edit:true}); daigram.dispatch({op:"setTool",tool:"arrow"})`);
  const from = await itemPt(1), to = await p.eval(`(()=>{const r=document.querySelectorAll("#box-lsB .it")[0].getBoundingClientRect();return [r.left+20,r.top+r.height/2]})()`);
  await p.drag(from[0], from[1], to[0], to[1], 14);
  const add = await last(); assert.equal(add.op, "addWire"); assert.deepEqual([add.from, add.fromItem, add.to, add.toItem], ["lsA", 1, "lsB", 0]);
  assert.equal(await p.eval(`ROOT.W.some(w=>w.from==="lsA"&&w.fromItem===1&&w.toItem===0)`), true);
  assert.equal(p.logs.filter(l => /EXCEPTION/.test(l)).length, 0, p.logs.join("\n"));
  await p.eval(`daigram.dispatch({op:"setMode",edit:false}); daigram.dispatch({op:"details",open:true}); localStorage.clear()`); await p.close();
});

test("sequence messages run straight across the lifelines between their ends", opts, async () => {
  const p9 = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p9.waitFor(`window.daigram`);
  const res = await p9.eval(`[...[["la",40],["lb",46],["lc",52]].map(([id,c])=>daigram.dispatch({op:"addBox",id,n:id,kind:"lifeline",col:c,row:20,cw:3,ch:8})),
    daigram.dispatch({op:"addWire",from:"la",to:"lc",kind:"sync",label:"across",row:23})]`);
  assert.ok(res.every(r => r.ok), JSON.stringify(res));
  const d = await p9.eval(`wireNodes.find(n=>DISP.W[n.wi]&&DISP.W[n.wi].label==="across").path.getAttribute("d")`);
  const ys = [...d.matchAll(/,(-?[\d.]+)/g)].map(m => Math.round(+m[1]));
  assert.equal(new Set(ys).size, 1, "one horizontal line through lb, not routed around it: " + d);
  await p9.close();
});

test("opened as a plain file, recording falls back to the browser", opts, async () => {
  const p3 = await openPage(chrome, "file://" + path.join(dir, "t.html"));
  await p3.waitFor(`window.daigram && daigram.query({q:"view"}).recording.sink==="browser"`);
  assert.match(await p3.eval(`document.getElementById("recStatus").title`), /in this browser/);
  assert.equal(page.logs.filter(l => l.startsWith("EXCEPTION")).length, 0, page.logs.join("\n"));
  await p3.close();
});

test("the UML showcase renders every shape, marker and zone kind", opts, async () => {
  const p = await openPage(chrome, `http://127.0.0.1:${srv.port}/uml.html`);
  await p.waitFor(`window.daigram && document.querySelectorAll(".box").length>40`);
  const r = await p.eval(`(()=>{ const kinds=Object.values(DISP.BOX).map(b=>b.kind||"box");
    const used=[...document.querySelectorAll("path.wire")].flatMap(e=>[e.getAttribute("marker-end"),e.getAttribute("marker-start")]).filter(Boolean);
    return { warn:document.querySelectorAll("path.wire.warn").length,
      decoFilled:[...document.querySelectorAll("svg.deco")].filter(s=>s.innerHTML.trim()).length,
      needDeco:kinds.filter(k=>!["box","class","interface","enum","datatype","object","state","action","crc","list"].includes(k)).length,
      shaped:document.querySelectorAll(".box.shaped").length,
      markersMissing:used.filter(u=>!document.querySelector(u.slice(4,-1))).length,
      dashed:document.querySelectorAll("path.wire.dashed").length,
      endLabels:document.querySelectorAll("text.wlabel.end:not(.bg)").length,
      zoneKinds:[...new Set([...document.querySelectorAll(".zone")].map(z=>z.className.replace("zone","").trim()))].sort(),
      dividers:document.querySelectorAll(".zone .zdiv").length,
      compartments:document.querySelectorAll(".box.k-class .cp:not(.none)").length,
      stereo:[...document.querySelectorAll(".box .st")].filter(e=>e.style.display!=="none").map(e=>e.textContent) }; })()`);
  assert.equal(r.warn, 0);
  assert.equal(r.decoFilled, r.needDeco);           // every non-rectangle kind (and component/artifact icons) drew its outline
  assert.ok(r.shaped >= 20);
  assert.equal(r.markersMissing, 0);
  assert.ok(r.dashed >= 8); assert.ok(r.endLabels >= 4);
  assert.deepEqual(r.zoneKinds, ["boundary", "frame", "lane"]);
  assert.equal(r.dividers, 1);
  assert.equal(r.compartments, 8);                 // 4 classes × attrs + ops
  for (const t of ["«interface»", "«enumeration»", "«dataType»", "«component»", "«artifact»", "«device»"]) assert.ok(r.stereo.includes(t), t);
  assert.equal(p.logs.filter(l => /EXCEPTION/.test(l)).length, 0, p.logs.join("\n"));
  await p.close();
});

test("editing a .daigram.json live: Save writes the file; a change on disk reloads the page", opts, async () => {
  const { sourceText, readSource } = await import("../daigram.mjs");
  const f = path.join(dir, "live.daigram.json"), core = (await import("../daigram.mjs")).loadCore();
  fs.writeFileSync(f, sourceText({ daigram: 1, title: "Live", root: core.serializeDiagram(core.normDiag({ GRID: { cols: 18, rows: 11, cell: 64, gap: 5 } })) }));
  const p = await openPage(chrome, `http://127.0.0.1:${srv.port}/live.daigram.json?view`);
  await p.waitFor(`window.daigram && daigram.query({q:"view"}).recording.sink==="server"`);
  assert.equal(await p.eval(`SOURCE`), "/live.daigram.json");
  assert.equal((await p.eval(`daigram.dispatch({op:"addBox",id:"x",n:"From page",col:1,row:1,cw:3,ch:2})`)).ok, true);
  assert.equal(await p.eval(`document.getElementById("btnSave").textContent`), "Save •");          // unsaved
  assert.equal((await p.eval(`daigram.dispatch({op:"save"})`)).writing, "/live.daigram.json");
  await p.waitFor(`document.getElementById("btnSave").textContent.startsWith("Saved")`);
  assert.equal(readSource(fs.readFileSync(f, "utf8")).root.boxes.x.n, "From page");
  // an agent changes the file on disk → the (clean) page reloads with it
  const src = readSource(fs.readFileSync(f, "utf8")); src.root.boxes.y = { n: "From disk", s: "", cls: "", col: 6, row: 1, cw: 3, ch: 2 };
  fs.writeFileSync(f, sourceText(src));
  await p.waitFor(`!!document.getElementById("box-y")`, 6000);
  assert.equal(await p.eval(`!!document.getElementById("box-x")`), true);
  // the downloadable single file is self-contained and not tied to the source
  assert.match(await p.eval(`buildSaveHtml()`), /let SOURCE=null;/);
  await p.close();
});

test("draw inside an expanded box: resize it (neighbours make room), add boxes and an arrow in it", opts, async () => {
  const { sourceText, readSource, loadCore } = await import("../daigram.mjs"), core = loadCore();
  const f = path.join(dir, "nest.daigram.json"), root = core.normDiag({ GRID: { cols: 18, rows: 11, cell: 64, gap: 5 } });
  root.BOX.p = { n: "P", s: "", cls: "", col: 1, row: 1, cw: 3, ch: 2 }; root.BOX.q = { n: "Q", s: "", cls: "", col: 6, row: 1, cw: 3, ch: 2 };
  fs.writeFileSync(f, sourceText({ daigram: 1, title: "Nest", root: core.serializeDiagram(root) }));
  const p = await openPage(chrome, `http://127.0.0.1:${srv.port}/nest.daigram.json?view`);
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1800, height: 1300, deviceScaleFactor: 1, mobile: false });
  await p.waitFor(`window.daigram && daigram.query({q:"view"}).recording.sink==="server"`);
  const last = () => p.eval(`(()=>{const l=daigram.log().filter(e=>e.k==="cmd");return l[l.length-1]})()`);
  const cellPt = (c, r) => p.eval(`(()=>{const s=stage.getBoundingClientRect(),k=DISP.GRID.cell*zoom;return [s.left+(${c}+.5)*k,s.top+(${r}+.5)*k]})()`);
  await p.eval(`daigram.dispatch({op:"setMode",edit:true})`);
  await p.eval(`document.getElementById("box-p").querySelector(".boxexp").click()`);   // ＋ create a sub-canvas
  assert.equal((await last()).cmd.op, "addSub");
  await p.eval(`document.getElementById("box-p").querySelector(".boxexp").click()`);   // ⤢ expand
  const P = await p.eval(`[DISP.BOX.p.col,DISP.BOX.p.row,DISP.BOX.p.cw,DISP.BOX.p.ch]`);
  // resize the expanded box with its SE lever: two cells wider
  const [px, py] = await p.center("p"); await p.mouse("mousePressed", px, py); await p.mouse("mouseReleased", px, py, 0);
  const se = await p.eval(`(()=>{const r=document.querySelector(".lever.se").getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
  const k = await p.eval(`DISP.GRID.cell*zoom`); await p.drag(se[0], se[1], se[0] + 2 * k, se[1]);
  const rs = await last();
  assert.deepEqual(rs.cmd, { op: "setOpenSize", id: "p", cw: P[2] - 2 + 2, ch: P[3] - 3 });
  assert.deepEqual(await p.eval(`[ROOT.BOX.p.cw,ROOT.BOX.p.ch]`), [3, 2]);                // collapsed size untouched
  const P2 = await p.eval(`[DISP.BOX.p.col,DISP.BOX.p.row,DISP.BOX.p.cw,DISP.BOX.p.ch]`), Q = await p.eval(`[DISP.BOX.q.col,DISP.BOX.q.row,DISP.BOX.q.cw,DISP.BOX.q.ch]`);
  assert.ok(Q[0] >= P2[0] + P2[2] || Q[1] >= P2[1] + P2[3], "q was pushed clear: " + JSON.stringify({ P2, Q }));
  // + Box twice inside, then an arrow between them. The drags start on the box's margin row (row +1, above the
  // drawing area) — anywhere inside an expanded box counts, the new box snaps into the drawing area
  for (const dc of [0, 4]) {
    await p.eval(`document.querySelector('.tool[data-tool="box"]').click()`);
    const [x0, y0] = await cellPt(P2[0] + 1 + dc, P2[1] + 1), [x1, y1] = await cellPt(P2[0] + 2 + dc, P2[1] + 2);
    await p.drag(x0, y0, x1, y1);
    const a = await last(); assert.equal(a.cmd.op, "addBox"); assert.equal(a.cmd.parent, "p"); assert.deepEqual([a.cmd.col, a.cmd.row], [dc, 0]); assert.equal(a.ok, true);
  }
  await p.eval(`document.querySelector('.tool[data-tool="arrow"]').click()`);
  const [ax, ay] = await p.center("p/n0"), [bx, by] = await p.center("p/n1"); await p.drag(ax, ay, bx, by);
  assert.deepEqual((await last()).cmd, { op: "addWire", from: "p/n0", to: "p/n1" });
  assert.equal(await p.eval(`document.querySelectorAll("path.wire.warn").length`), 0);
  await p.eval(`daigram.dispatch({op:"save"})`); await p.waitFor(`document.getElementById("btnSave").textContent.startsWith("Saved")`);
  const savedRoot = readSource(fs.readFileSync(f, "utf8")).root, saved = savedRoot.boxes.p;
  assert.deepEqual([saved.cw, saved.ch, saved.ecw, Object.keys(saved.sub.boxes).length, "wires" in saved.sub, savedRoot.wires.filter(w => w.from === "p/n0" && w.to === "p/n1").length], [3, 2, P[2] - 2 + 2, 2, false, 1]);
  assert.equal(p.logs.filter(l => /EXCEPTION/.test(l)).length, 0, p.logs.join("\n"));
  await p.close();
});

test("cross-level arrows: drawn only when both ends are displayed; drawn and deleted with the mouse", opts, async () => {
  const p = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1800, height: 1300, deviceScaleFactor: 1, mobile: false });
  await p.waitFor(`window.daigram`);
  await p.eval(`try{localStorage.clear()}catch(_){}; daigram.dispatch({op:"collapseAll"})`);
  assert.equal((await p.eval(`daigram.batch([{op:"addBox",parent:"c",id:"x",n:"X",col:1,row:1,cw:3,ch:2},
    {op:"addWire",from:"a",to:"b/h1",label:"W1"},{op:"addWire",from:"b/h2",to:"c/x",label:"W2"},
    {op:"addWire",from:"b/h3/w1",to:"c/x",label:"W3"},{op:"addWire",from:"b/h1",to:"b/h3/w2",label:"W4"}])`)).ok, true);
  const want = { "": [], "b": ["W1"], "c": [], "b,c": ["W1", "W2"], "b,b/h3": ["W1", "W4"], "b,b/h3,c": ["W1", "W2", "W3", "W4"], "b/h3,c": [] };
  for (const [ex, exp] of Object.entries(want)) {
    await p.eval(`daigram.batch(${JSON.stringify([{ op: "collapseAll" }, ...(ex ? ex.split(",") : []).map(id => ({ op: "expand", id }))])})`);
    assert.deepEqual(await p.eval(`wireNodes.map(n=>DISP.W[n.wi].label||"").filter(l=>/^W\\d$/.test(l)).sort()`), exp, "expanded {" + ex + "}");
    assert.equal(await p.eval(`document.querySelectorAll("path.wire.warn").length`), 0);
  }
  await p.eval(`daigram.batch([{op:"collapseAll"},{op:"expand",id:"b"},{op:"expand",id:"c"}]); daigram.dispatch({op:"setMode",edit:true}); daigram.dispatch({op:"fit",on:true})`);
  await p.eval(`document.querySelector('.tool[data-tool="arrow"]').click()`);
  const [ax, ay] = await p.center("b/h1"), [bx, by] = await p.center("c/x"); await p.drag(ax, ay, bx, by, 14);
  const last = () => p.eval(`(()=>{const l=daigram.log().filter(e=>e.k==="cmd");return l[l.length-1]})()`);
  assert.deepEqual((await last()).cmd, { op: "addWire", from: "b/h1", to: "c/x" });
  assert.equal(await p.eval(`ROOT.W.some(w=>w.from==="b/h1"&&w.to==="c/x")`), true);   // in the one flat list
  const wid = await p.eval(`ROOT.W.find(w=>w.from==="b/h1"&&w.to==="c/x").id`);
  await p.eval(`document.querySelector('.tool[data-tool="del"]').click()`);
  const mid = await p.eval(`(()=>{const n=wireNodes.find(n=>n.from==="b/h1"&&n.to==="c/x"), q=n.path.getPointAtLength(n.path.getTotalLength()/2), s=stage.getBoundingClientRect(); return [s.left+q.x*zoom, s.top+q.y*zoom]})()`);
  await p.mouse("mousePressed", mid[0], mid[1]); await p.mouse("mouseReleased", mid[0], mid[1], 0);
  assert.deepEqual((await last()).cmd, { op: "deleteWire", id: wid });
  assert.equal(p.logs.filter(l => /EXCEPTION/.test(l)).length, 0, p.logs.join("\n"));
  await p.eval(`daigram.dispatch({op:"setMode",edit:false}); daigram.dispatch({op:"collapseAll"}); localStorage.clear()`);
  await p.close();
});

test("arrows route AROUND an expanded box unless one of their ends is inside it (nested, cross-subtree, fallback)", opts, async () => {
  const p = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1800, height: 1300, deviceScaleFactor: 1, mobile: false });
  await p.waitFor(`window.daigram`);
  const mk = await p.eval(`(()=>{ localStorage.clear(); const empty={v:4,root:{grid:{cols:24,rows:16,cell:64,gap:5},boxes:{},wires:[],zones:[],desc:{},flows:[]}};
    return daigram.batch([{op:"load",state:empty},
      {op:"addBox",id:"L",n:"L",col:1,row:6,cw:3,ch:2},{op:"addBox",id:"R",n:"R",col:14,row:6,cw:3,ch:2},
      {op:"addBox",id:"http",n:"http",col:7,row:5,cw:3,ch:2},{op:"addBox",parent:"http",id:"x",n:"x",col:1,row:1,cw:3,ch:2},
      {op:"addBox",parent:"http",id:"tbm",n:"tbm",col:6,row:1,cw:3,ch:2},{op:"addBox",parent:"http/tbm",id:"q",n:"q",col:1,row:1,cw:3,ch:2},
      {op:"addBox",id:"config",n:"config",col:7,row:11,cw:3,ch:2},{op:"addBox",parent:"config",id:"prov",n:"prov",col:1,row:1,cw:3,ch:2},
      {op:"addWire",from:"L",to:"R",label:"outer"},{op:"addWire",from:"L",to:"http/x",label:"into-http"},
      {op:"addWire",from:"http/tbm/q",to:"config/prov",label:"cross"},{op:"addWire",from:"http/x",to:"R",label:"out-of-http"},
      {op:"addWire",from:"R",to:"http",label:"to-container"}]); })()`);
  assert.equal(mk.ok, true, JSON.stringify(mk.results.filter(r => !r.ok)));
  await p.eval(`daigram.batch([{op:"collapseAll"},{op:"expand",id:"http"},{op:"expand",id:"http/tbm"},{op:"expand",id:"config"}])`);
  const res = await p.eval(`wireNodes.map(n=>{ const w=DISP.W[n.wi], own=new Set();
    [w.from,w.to].forEach(f=>{const s=f.split("/");for(let i=1;i<=s.length;i++)own.add(s.slice(0,i).join("/"));});
    const pts=n.path.getAttribute("d").slice(1).split(" L").map(t=>t.split(",").map(Number)).slice(1,-1);   // the cell centres it runs through
    const inside=f=>{const R=boxRect(DISP.BOX[f]);return pts.some(([x,y])=>x>R.x&&x<R.x+R.w&&y>R.y&&y<R.y+R.h);};
    const conts=Object.keys(DISP.BOX).filter(f=>DISP.BOX[f]._container);
    return {label:w.label, warn:n.path.classList.contains("warn"), crossesForeign:conts.filter(f=>!own.has(f)&&inside(f)), enters:conts.filter(f=>own.has(f)&&inside(f)).sort()}; })`);
  const by = Object.fromEntries(res.map(r => [r.label, r]));
  for (const l of ["outer", "into-http", "cross", "out-of-http", "to-container"]) {
    assert.ok(by[l], l + " drawn"); assert.equal(by[l].warn, false, l + " red");
    assert.deepEqual(by[l].crossesForeign, [], l + " crosses a foreign expanded box");
  }
  assert.deepEqual(by.outer.enters, []);
  assert.deepEqual(by.cross.enters, ["config", "http", "http/tbm"]);   // cross-subtree: enters both containers (and the nested one)
  assert.ok(by["into-http"].enters.includes("http"));
  // fallback: when every free cell lies inside a foreign expanded box, the wire crosses it instead of turning red
  const fb = await p.eval(`(()=>{ DISP={ZONES:[],DESC:{},FLOWS:[],origin:[0,0],GRID:{cols:8,rows:5,cell:64,gap:5}, BOX:{ c:{n:"c",col:0,row:0,cw:8,ch:5,_container:true,_depth:0},
      a:{n:"a",col:1,row:1,cw:1,ch:1,_depth:1}, b:{n:"b",col:6,row:1,cw:1,ch:1,_depth:1} }, W:[{from:"a",to:"b"}]};
    routeAndDraw(); const strict=ENG.route("a","b",null,null,false,false); ENG=makeEngine();
    return {strict:!!strict, drawn:wireNodes.length, red:document.querySelectorAll("path.wire.warn").length}; })()`);
  assert.deepEqual(fb, { strict: false, drawn: 1, red: 0 });
  assert.equal(p.logs.filter(l => /EXCEPTION/.test(l)).length, 0, p.logs.join("\n"));
  await p.eval(`localStorage.clear()`); await p.close();
});

test("hovering an expanded box keeps the arrows of its children visible and highlights its outside connections", opts, async () => {
  const p = await openPage(chrome, `http://127.0.0.1:${srv.port}/t.html`);
  await p.send("Emulation.setDeviceMetricsOverride", { width: 1800, height: 1300, deviceScaleFactor: 1, mobile: false });
  await p.waitFor(`window.daigram`);
  await p.eval(`localStorage.clear(); daigram.dispatch({op:"collapseAll"}); daigram.dispatch({op:"addWire",from:"g",to:"b/h1",label:"into-child"});
    daigram.dispatch({op:"expandAll"}); daigram.dispatch({op:"fit",on:true})`);
  const pt = await p.eval(`(()=>{const R=boxRect(DISP.BOX.b), s=stage.getBoundingClientRect(); return [s.left+(R.x+R.w-30)*zoom, s.top+(R.y+R.h-30)*zoom]})()`);
  await p.mouse("mouseMoved", pt[0], pt[1], 0); await new Promise(r => setTimeout(r, 150));   // a real hover over b's empty interior
  const st = await p.eval(`Object.fromEntries(wireNodes.map(n=>[n.from+"→"+n.to,(n.path.classList.contains("dimw")?"dim":"")+(n.path.classList.contains("hot")?"hot":"")]))`);
  for (const w of ["b/h1→b/h2", "b/h2→b/h3", "b/h3/w1→b/h3/w2"]) assert.equal(st[w], "", w + " (inside b) must stay as it is");
  for (const w of ["a→b", "b→d", "g→b/h1"]) assert.equal(st[w], "hot", w + " (crosses b's border) is b's connection");
  assert.equal(st["c→f"], "dim");
  assert.equal(await p.eval(`boxEls.g.classList.contains("adj")&&!boxEls.g.classList.contains("dim")`), true);   // g connects to a child of b
  await p.eval(`daigram.dispatch({op:"collapseAll"}); localStorage.clear()`); await p.close();
});
