# java2daigram

Turns a Java source tree into a [daigram](../README.md) diagram: **every class is an expandable box**, and inside it
sit one box per field, per method / constructor and per nested type.

```bash
cd java2daigram && npm install                      # once (web-tree-sitter + Java grammar, no JDK needed)
node java2daigram.mjs <src-dir>... -o out/x.daigram.json --title "My module" --build   # → out/x.html
node java2daigram.mjs <src-dir> -o out/focus.daigram.json --only SkydioClient,SkydioTelemetryStream --build   # focus view
node java2daigram.mjs <src-dir> -o out/start-seq.daigram.json --seq SkydioClient.start --build   # sequence diagram
```

Options: `--only A,B` (just these top-level classes), `--no-reads` (drop field-read arrows), `--crc` (collapsed classes drawn as CRC cards, see below), `--exclude REGEX`
(default skips `test/`, `target/`, `node_modules/`), `--model m.json` (dump the extracted model).

The generators only lay the diagram out. `build.mjs` then replays that layout as daigram commands (`addBox`,
`addWire`, `setDesc`…) through the engine's core, so the written model is the engine's own and a box that overlaps
another, or an arrow the engine would refuse, stops the run with the offending command.

## The rules

A field has a life: it is **declared**, maybe **initialized** with a placeholder, **assigned** its real value, and the
value is **instantiated** (`new`) and **injected** by someone else. Arrows show each step:

| arrow | meaning |
|---|---|
| teal dashed `create` | a constructor / method / field initializer contains `new X(...)` (or `X::new`) → class X |
| blue | a member calls a method (`start()` → `configureInventoryDiscovery()`) |
| orange | a member writes a field (`f = …`, `f++`, `atomicF.set(…)`) |
| grey dashed | a member reads a field (logger fields are skipped) |
| purple `⇒ arg` | **injection**: the argument of a call / constructor is stored into a field by the callee (setter, late or constructor injection). Only collaborators and callbacks count, not plain data |
| purple dashed + label | a method reference `this::m` / `obj::m` is passed on |
| generalization / realization | `extends` / `implements`, and a method that implements or overrides a supertype's method (`SkydioInstance.onInventoryUpdated()` → `SkydioListener.onInventoryUpdated()`) |

A call through an interface is drawn to the interface's method (which code runs is only known at runtime), so the implementation arrow
is what lets you follow it. Pass several source folders (library **and** the application using it) and the chain closes.
An interface method that the code calls but that outside code implements is described as a **notification hook**: `Notification hook for outside code
(does nothing by default).`, or `…, implemented by SkydioInstance.` when the implementer is among the scanned folders.

Every arrow carries a **tag** (`calls`, `reads`, `writes`, `instantiates`, `injects`, `references`, `extends`, `implements`; the collapsed class-to-class summary arrows are `overview: new` and `overview: uses`), so the **Arrows ▾** dropdown in the toolbar can switch each kind on and off (it also shows how each is drawn).

Each field box carries a **set-at badge**: `decl`, `empty at decl`, `ctor`, `late: m()`, `by Other.m` or `never set`.
For fields that are injected late, a **Flow** button highlights the whole lifecycle (injector, setter, field, readers).

**Details pane rule:** every box opens with one plain summary sentence, then the facts.
- The sentence is the author's own first Javadoc sentence (cut at about 110 characters; the full text goes under "Doc:") or, without Javadoc, a generated one: `Holds a Logger.`, `Builds a new SkydioClient.`, `Returns running.`, `A class with 28 fields and 31 methods. Creates VehicleApi, FlightApi and 15 more.`
- Fields add a second short sentence about their life: `Starts empty, filled in later by configureInventoryDiscovery().`
- Below come the bullets (set at, written by, injected by, read by, calls, called by …), `Defined at: file:line`, and the declaration. All text is HTML-escaped, because the pane renders it as HTML.

Arrows are written at the root with slash paths, so a member arrow shows only when both classes are expanded;
collapsed, you see one arrow per class pair. The details pane (click a box) lists callers, callees, writers, readers, and `file:line`.

## Package map (`--packages`)
`--packages` draws the library view: every **package** is an expandable box (flat at the root, named relative to the
common prefix), every **type** a **list box** inside it whose items are its fields, constructors and methods.
**Import arrows** (tag `imports`) join a class to every scanned class its file imports. **Specter arrows** join a
method to the member of *another* class it uses (tag `calls` / `reads` / `writes` / `injects` / `creates`); they show
when you press the method in its list.

The prose comes from `--desc descriptions.json` — `{packages:{pkg:text}, classes:{fqn:{d,pts}}, members:{"fqn#id":text},
imports:{"A -> B":text}, uses:{"A#id -> B#id":text}}` — written by someone (or an agent) who read the code; anything
missing falls back to the Javadoc, then to a plain sentence. `--todo todo.json` writes the full list of keys to fill,
with signatures and source lines.

```bash
node java2daigram.mjs <src-dir> -o out/lib.daigram.json --packages --todo out/lib.todo.json          # skeleton + what to describe
node java2daigram.mjs <src-dir> -o out/lib.daigram.json --packages --desc out/lib.desc.json --build  # with the descriptions
```

## CRC cards (`--crc`)
With `--crc` every collapsed class is a **CRC card** (box kind `crc`): its name on top, **Responsibilities** on the left and
**Collaborators** on the right. Expanding it (⤢) still shows the fields and methods. Both columns are generated from the code:
- Responsibilities: the author's first Javadoc sentence; what it is (enum values, record contents, a callback interface's events,
  `implemented by`); `acts as Listener: handles …`; `runs work on its own thread (field)` for executor / thread fields and
  `schedules on a timer: m()` for `schedule…(this::m)`; `notifies outside code via Listener`; the operations other classes use
  (`create / list / update / delete schedule`, `start, stop`, `gives access to: …`); `creates …`; `keeps: …` (its state).
  Nothing is shortened: every list is complete, lines wrap, and each card is made as tall as its text needs
  (the rows of a package grow with their tallest card). The details pane repeats both columns.
- Collaborators: the scanned classes it calls, creates, reads, writes or hands things to, and library types it holds in
  fields, marked `(ext)` (`HttpClient (ext)`, `WebSocket (ext)`). They sit **next to the responsibility that needs them**:
  each row lists what that row's code touches (the public methods plus the private helpers they call, and the types of the
  fields they read or write). A collaborator that only constructors or unreachable private code use goes in a last row,
  `set-up and internal helpers`. In the source, `collab[i]` is the comma-separated cell for `resp[i]`.

## Sequence diagrams (`--seq Class.method`)
Traces what happens when one method runs and draws it as a UML sequence diagram (lifelines, messages, activation bars):
- The method body is walked in source order. Each call the extractor resolved becomes a message, and the callee's body is
  walked in turn: `--depth N` levels (default 4), each method drawn once. `↻ again` = it calls itself again (a polling
  loop), `(see above)` = already drawn, `…` = deeper than the limit. Interface methods (hooks) are not expanded.
- `for` / `while` → `loop [...]`, `if` → `opt [...]` or `alt [...]` with an `[else]` divider, `catch` → `opt [on X]`.
- Calls on fields of library types go to a yellow `«library»` lifeline (`HttpClient`, `ScheduledExecutorService` …).
- **Threads:** a method reference or lambda handed to an executor or future (`scheduler.execute(this::runDiscovery)`,
  `whenComplete(...)`) is drawn in an `async [later, on a X thread]` frame; an object of ours handed to a library that calls
  it back (`new TelemetryListener(...)` passed to `buildAsync`) gets a `callbacks [WebSocket.Listener, on X threads]` frame
  with its `@Override` methods.
- A call through an injected callback (`discovery.run()`, where `discovery` was set from `this::discoverInventory`) goes to
  the method that was injected: `discovery.run() ⇒ discoverInventory()  [this::discoverInventory]`.
- Logging, plain JDK values (String, collections, `Atomic*`) and exceptions are left out. Arrows are tagged `calls`,
  `library calls`, `async (other thread)`, `callbacks` and `creates`, so the Arrows ▾ dropdown filters them.

## Not covered (by design, for now)
Reflection and framework wiring (`@Inject`, Spring…), values flowing through more than one call, and Java 21 pattern
`switch` (the parser recovers; the rest of the file is still read). Hand-added arrows are not preserved on regeneration yet.
