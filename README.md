# daigram

A tiny, **self-contained interactive HTML diagram engine** — one `.html` file, no
build step, no dependencies, opens in any browser (desktop and touch/iPad).

Boxes and arrows snap to a **cell grid**; arrows **auto-route** with a collision
rule (no two share a cell in the same orientation, so perpendicular crossings
render as a clean `+`). It doubles as a config-driven engine *and* a touch-friendly
visual editor.

## Features
- **Grid-snapped boxes** (integer cell blocks) and **auto-routed orthogonal arrows**
  (A\* router, deterministic). Arrows **never cross boxes**: when a channel is
  over-crowded the router reroutes *around* the boxes sharing a lane (drawn dashed);
  the dashed-red direct fallback appears only if a target has no box-avoiding path at all.
- **Hover/highlight** — hovering a box lights it + its connections and dims the rest; click to pin.
- **Visual edit mode** (toggle **✎ Edit**), fully **touch-first** (native touch + pointer/mouse):
  - **+ Box** drag over empty cells (or tap for a default box)
  - **Select** drag to move, orange corner **levers** to resize
  - **+ Arrow** drag box → box across cells
  - **Delete**, **double-tap a box to edit its title inline**
  - **Pan / infinite canvas** — drag empty grid; the grid grows as you pan toward any edge
  - **Undo / Redo** (buttons or ⌘/Ctrl+Z, ⌘/Ctrl+⇧Z)
  - **Copy config** — emits the `GRID`/`BOX`/`W` literals back out
- **Nested / inline-expandable boxes** — a box can carry its own canvas (`sub`). Click the **⤢** button
  to **expand it in place**: the box enlarges to show its contents at full size and pushes the other
  boxes aside ("insert space"). Multiple boxes open at once, recursively — **⤢ Expand all** shows the
  whole hierarchy on one canvas; **⤡** collapses. Expansion is a view overlay (the base tree stays
  editable in Edit mode); the flattened display reuses the same router/zoom/pan.
  - **Expanded size ≠ collapsed size:** resizing an *expanded* box sets its drawing area (`ecw`/`ech`, command
    `setOpenSize`) — the collapsed box keeps its own `cw`/`ch`. A box with an expanded size shows its sub-canvas at
    its own coordinates, so drawing inside never shifts what's there. ＋ (create a sub-canvas) starts with an 8×5 area.
    In Edit mode, **+ Box** and **+ Arrow** work inside an expanded box.
  - **Only what's in the way moves:** a grown container pushes a box only if it would overlap it or
    come closer than a 1-cell routing channel (boxes that were touching stay touching), right or down —
    whichever is the shorter push. A **zone moves as one rigid group** and grows around its own members.
    Check any expansion with `{"q":"layout","all":true}` → `overlaps` (always empty).
  - **Arrows go around an expanded box** unless one of their ends is that box or inside it (so arrows between
    its children, and cross-subtree arrows like `http/tbm → config/prov`, still enter it). If there's no way
    around, the arrow crosses it rather than turning red.
- **Simplify (◎)** — the button left of ⤢ on every box that has arrows opens a **closable, draggable, resizable window**
  inside the page with a small copy of the diagram: that box plus everything an arrow connects it to (a shrunk box stays a plain box and uses only its own arrows; one you have expanded also brings the arrows of its inside), found in the *whole*
  model (any depth, even inside collapsed boxes; each neighbour sits inside its parent boxes, which hold only the boxes that
  matter). Boxes keep their **relative positions** (left/right/above/below and the offsets of boxes stacked over each other,
  as in the layout you currently see); only the empty space between them is squeezed out. Arrows are copied without paths
  and **auto-routed**. The window is a full daigram page (hover, details, zoom, **Arrows ▾**, expand) that records nothing
  and saves nothing. Commands: `simplify {id}` (once per box) and `closeSimplify {id?}` (no id closes all); query
  `{"q":"simplify","id":…}` returns the small model, headless too.
- **Code listings** — a box with `code:"…"` (and `cls:"code"`) shows it as a monospace listing under its title.
  - **Arrows are their own entities** — one flat list `W` (`wires` in a source file), not part of any level. An arrow is
    `{id, from, to, …}` with `from` / `to` full slash-paths (`{from:"p1/childA", to:"p2/childB"}`). It renders **only
    when both endpoints are visible** — i.e. when both parents are expanded — so you can draw child↔child links between
    two different containers that appear once you drill into both. Draw one in Edit mode with **+ Arrow**. Moving a box
    into another container just re-points the arrow's end; it keeps its `id` (address an arrow by `id` in `setWire` /
    `deleteWire`; `from`/`to`/`nth` still work). Which level it is drawn in is derived (the lowest box holding both ends;
    `{"q":"wires"}` lists it).
  - **Routes** — a hand-made layout is `route:{level, path|row}`: its cells are in the coordinates of one `level` (the
    box, `""` = root, holding both ends as direct children). If the ends stop being siblings in that level, the route
    is dropped and the arrow auto-routes again.
  - **Arrow details** — an arrow can carry its own details-pane text: `{op:"setDesc",wire:"w3",cat,d,pts,eg,code}`
    (stored as the arrow's `desc`, so it moves and is deleted with the arrow). Click an arrow to select it
    (`{op:"select",wire:"w3"}`, recorded): the pane shows its label, its two ends and its details; its ends light up.
  - **Specter arrows** — an arrow with an end on a **list box item**: `fromItem` / `toItem` (0-based) on `addWire` /
    `setWire`, e.g. `{op:"addWire",from:"svc",fromItem:0,to:"repo",toItem:1}`. Every list line has a dot on its right;
    a lit dot means the item has specters. They are **hidden until you press the item** (hovering it does not show
    them), then they leave from its dot. They are routed on their own: they neither take lanes from the normal arrows
    nor are blocked by them, only by boxes; they are always auto-routed (no `path` / `row`). Two items of the same box
    are joined by a bracket beside it. If an item's right side is off the grid the arrow leaves from another side.
    Fewer items (or a box that stops being a list) deletes the specters of the items that are gone (`setBox` returns
    `dropped`). In Edit mode, drag with **+ Arrow** from an item's line (to another box or another item's line).
    Headless: `{"q":"routes","specters":true}` (item rows estimated from the page's line metrics).
- **Zoom** (+/−, Fit), a **details pane** below the canvas (fixed height; ✕ closes it, **▴ Details** brings it back), named **Flow** highlight buttons, **zones** (grouping rectangles).
- **Persistence** — autosaves to `localStorage`, plus Export/Import JSON. A build stamp
  means a newer copy of the file ignores stale saved layouts.

## Where a diagram lives: a source file + a built page
```
system.daigram.json   the diagram (boxes, arrows, zones, title, header text, own CSS) — edit this, keep it in git
      │  node daigram.mjs build system.daigram.json
      ▼
system.html           generated: the current engine with the data baked in — ONE self-contained file to send / host
```
- The source is pretty-printed with **one box / arrow / zone per line**, so moving a box is a one-line git diff.
- **Edit live:** `node daigram.mjs serve`, then open `http://127.0.0.1:4173/system.daigram.json?view` (the folder
  listing links it). The page runs the current engine on the file's data; **Save** writes back to the `.json`
  (`Save •` = unsaved changes). If the file changes on disk (an agent ran `apply`), the page reloads by itself.
- **Engine updates** reach every diagram on the next `build` — no per-file upgrades.
- Existing `.html` diagrams keep working; `node daigram.mjs extract old.html` turns one into `old.daigram.json`.

## Quick start
```bash
node daigram.mjs new my-system.daigram.json --title "My system"
node daigram.mjs serve                     # open http://127.0.0.1:4173/my-system.daigram.json?view, draw, Save
node daigram.mjs build my-system.daigram.json   # → my-system.html, ready to send
```

Inside a page the model is a few literals in the `CONFIG (edit this)` block (the source's `root` holds the same
data); hand-editing a built page still works:

```js
let GRID = { cols:18, rows:11, cell:64, gap:5 };          // canvas = cols*cell × rows*cell
let BOX = {
  a: { n:"Title", s:"subtitle", cls:"blue", col:1, row:2, cw:3, ch:2 },   // cell block (min 1×1)
  // cls: "" green · blue · red · db · multi (decked); combine like "blue multi"
  b: { n:"Parent", col:7, row:2, cw:3, ch:2,                              // a box can nest its own canvas:
       sub:{ GRID:{cols:14,rows:9,cell:64,gap:5}, BOX:{ /* …recursive… */ }, ZONES:[], DESC:{}, FLOWS:[] } },
};
let W = [                                           // ALL arrows, any depth; from/to are full box paths; id is added if missing
  { from:"a", to:"b" },                             // sides + route fully auto
  { from:"a", to:"b", label:"sends", style:"f1" },  // style: ""|blue|f1|f2|f3
  { from:"a", to:"b", route:{ level:"", path:[[7,4],[7,5],[9,5]] } },   // hand-made cell path, in the cells of `level`
];
let ZONES = [ { col:0,row:1,cw:5,ch:9,label:"Group", kind:"eks" } ];  // kind: ""|eks(dashed)|edge(blue)
let DESC  = { a:{ cat:"…", d:"…", pts:["…"], eg:"…", code:"…" } };     // details-pane content
let FLOWS = [ { label:"Main path", nodes:["a","b"] } ];                // Flow buttons
```

**Tip:** leave empty rows/cols between boxes as routing channels — boxes packed
edge-to-edge force arrows to detour. If an arrow draws **dashed red**, open a
channel or enlarge the grid.

## UML
Every UML entity is a box `kind`, an arrow `kind` or a zone `kind` — see
[`examples/uml-showcase.html`](examples/uml-showcase.html), built only from
[`examples/uml-showcase.cmds.jsonl`](examples/uml-showcase.cmds.jsonl).

| | kinds | extra fields |
|---|---|---|
| **boxes** | `class` `interface` `enum` `datatype` `object` `component` `artifact` `package` `node` `note` `actor` `usecase` `state` `action` `initial` `final` `flowfinal` `terminate` `choice` `junction` `history` `fork` `send` `accept` `time` `port` `provided` `required` `lifeline` `crc` `list` | `stereo`, `attrs` / `ops` (compartments; state activities; enum literals; object slots), `resp` / `collab` (a `crc` card, shown while collapsed: `collab[i]` = the comma-separated collaborators of `resp[i]`), `items` (a `list` box: one left-aligned line per item, e.g. a class's methods; clicking a line shows *that item's* details — set them with `setDesc` + `item: <index>`), `abstract`, `acts` (lifeline activation bars `[[firstRow,lastRow]]`) |
| **arrows** | `association` `directed` `dependency` `generalization` `realization` `aggregation` `composition` `containment` `usage` `include` `extend` `sync` `async` `reply` `create` `transition` `anchor` (default `flow` = today's arrow) | `line` / `head` / `tail` override the preset; `fromLabel` / `toLabel` (multiplicity, role); `row` = a horizontal message on that row between side-by-side boxes (`from`=`to`: self-message); it may cross other lifelines below their heads |
| **arrow tags** | any string, set with `tag` on `addWire` / `setWire` (or `"tag"` in a `.daigram.json` wire) | The toolbar's **Arrows ▾** dropdown lists the tags like a legend (checkbox, a sample of the arrow, name, count); unchecked tags are hidden (`{op:"showTag",tag,on}`, view state, not saved; `daigram.query({q:"view"}).hiddenTags` lists them). Untagged arrows are always shown. Hidden arrows free their lanes, so the rest re-route. |
| **zones** | `frame` (name tag: `sd`, `alt`, `loop [..]`…), `boundary` (system), `lane` (swimlane) | `dividers: [[row, "[else]"]]` (frame operands) |

Aggregation/composition put the diamond at `from` (the whole). Shapes take their colours from `cls`.

## Commands — the only way to change a diagram
Every change goes through **one function, `dispatch(command)`**: toolbar buttons, mouse/touch gestures,
agents, and replays all build a small JSON command, e.g.

```json
{"op":"addBox", "parent":"b", "id":"svc", "n":"Service", "cls":"blue", "col":1, "row":1, "cw":3, "ch":2}
{"op":"addWire", "from":"a", "to":"b/svc", "label":"calls", "style":"f1"}
{"op":"addWire", "from":"a", "to":"c", "path":[[4,3],[5,3],[5,4],[5,5],[6,5]]}
{"op":"setWire", "id":"w0", "label":"renamed"}
{"op":"moveBox", "id":"b/svc", "col":5, "row":1}
```

- Boxes are addressed by **slash paths** (`"b/h3"` = box `h3` inside `b`'s sub-canvas); coordinates are
  **cells local to the box's own level**. Arrows are not in a level: they have an `id` (returned by `addWire`).
- Commands are **strict**: an unknown op/field, a wrong type, an overlap, a bad arrow path → a clear
  error and *no change*. An explicit arrow `path` must be orthogonal free cells from next-to-`from` to next-to-`to`.
- **Model** commands change the diagram (and undo history); **view** commands (`expand`, `select`, `zoom`,
  `setMode`, `undo`…) only change what is shown and need a live page.
- The full catalog with every field: `node daigram.mjs commands` (or `daigram.commands()` in the page).

The model logic lives in `<script id="daigram-core">` — DOM-free, so the Node CLI runs the very same code.
That includes the session (`DaigramCore.makeSession`): the model, the set of open boxes and the undo history.
The page and the headless replay both drive one, so open boxes change only through commands, never by assignment.
The core also holds the expanded view (`DaigramCore.display`) and the arrow router (`DaigramCore.makeRouter`), so both
run without a browser: `{"q":"routes","all":true}` returns every arrow's cells and how many found no path (`warn`).
In the page, what is shown is `DISP` (`DISP.BOX`, `DISP.W`, `DISP.GRID`…). The `GRID` / `BOX` / `W` literals of the
CONFIG block are only the starting model: they are cleared once it is loaded, the model is `ROOT`.
In the page: `window.daigram.dispatch(cmd)`, `.batch([cmds])`, `.query({q:"level",parent:"b"})`, `.replay(log)`.

## Recording & replay (always on)
Every dispatched command is recorded with its result and a hash of the model after it, plus a
session header holding the starting state, so **every session can be replayed exactly**.

```bash
node daigram.mjs serve            # serves this folder on http://127.0.0.1:4173/
# open http://127.0.0.1:4173/diagram-template.html — the toolbar shows "● → file" (always on, no pause)
# every session lands in recordings/<page>/<session>.jsonl
```

- Opened as a plain `file://`, recording stays in the browser (last 500 lines) — `Log ⤓` downloads it.
- **Replay** in the page with `Replay ⤒` (pick a `.jsonl`), or `…/page.html?replay=/recordings/…jsonl&speed=1`
  to watch it at recorded speed. Headless: `node daigram.mjs replay recordings/…jsonl` — both report the
  first step whose result or model hash differs from the recording. The header's `v` is the engine version
  that recorded it: a `v:1` recording (before arrows became one flat list) is checked against the hash that
  engine computed, so old recordings keep replaying.
- Lines: `{"k":"session"}` header · `{"k":"cmd"}` command (replayable) · `{"k":"trace"}` pointer/engine
  observations (debugging only).

## Agents: drive a diagram without touching HTML
```bash
node daigram.mjs new my-system.daigram.json --title "My system"     # empty diagram (source file)
node daigram.mjs apply my-system.daigram.json cmds.jsonl            # headless; all-or-nothing, recorded
node daigram.mjs query my-system.daigram.json '{"q":"level","parent":""}'
node daigram.mjs build my-system.daigram.json                       # → my-system.html
node daigram.mjs send '{"op":"addBox","n":"X","col":1,"row":1,"cw":3,"ch":2}'   # live: the page open via `serve`
node daigram.mjs send '{"q":"view"}'                               # live: what is shown, red (unroutable) arrows
```
`apply` reads JSONL (or a JSON array), prints one result per command, and writes the file only if every
command succeeded (`--keep-going` to write anyway). `apply` / `query` take a `.daigram.json` or an `.html`.

## Tests
```bash
npm test     # core unit tests + real-browser tests (headless Chrome via CDP; skipped if no Chrome)
```

## What's here
| file | what |
|------|------|
| `diagram-template.html` | the engine (what `build` bakes your data into; can also be copied and hand-edited) |
| `daigram.mjs` | local server (live editing of sources, recording to disk, live agent link) + CLI (`new`, `build`, `extract`, `apply`, `query`, `send`, `replay`, `upgrade`, `commands`) |
| `test/` | `core.test.mjs` (model/commands), `page.test.mjs` (headless Chrome), `cdp.mjs` (tiny DevTools driver) |
| `examples/*.daigram.json` + `*.html` | worked examples as source + built page: a web-service architecture, and the UML showcase (`uml-showcase.cmds.jsonl` = the commands that drew it) |
| `legacy-pixel-template.html` | the previous free-pixel engine (arbitrary x/y/w/h boxes); kept for old diagrams, **not** grid-compatible |

## Verify a diagram renders (optional)
```bash
google-chrome --headless --disable-gpu --no-sandbox --virtual-time-budget=3000 \
  --dump-dom "file://$PWD/my-diagram.html" | grep -c 'class="box'   # expect your box count
```

## Hosting
A single self-contained `.html` hosts anywhere — open it locally, upload to S3
with `--content-type text/html` (so the browser renders it instead of
downloading), or drop it into a GitHub gist and view via
`https://gistpreview.github.io/?<gist-id>`.
