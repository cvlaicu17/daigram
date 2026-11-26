# java2daigram

Turns a Java source tree into a [daigram](../README.md) diagram: **every class is an expandable box**, and inside it
sit one box per field, per method / constructor and per nested type.

```bash
cd java2daigram && npm install                      # once (web-tree-sitter + Java grammar, no JDK needed)
node java2daigram.mjs <src-dir>... -o out/x.daigram.json --title "My module" --build   # → out/x.html
node java2daigram.mjs <src-dir> -o out/focus.daigram.json --only SkydioClient,SkydioTelemetryStream --build   # focus view
```

Options: `--only A,B` (just these top-level classes), `--no-reads` (drop field-read arrows), `--exclude REGEX`
(default skips `test/`, `target/`, `node_modules/`), `--model m.json` (dump the extracted model).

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

Every arrow carries a **tag** (`calls`, `reads`, `writes`, `instantiates`, `injects`, `references`, `inheritance`; the collapsed class-to-class summary arrows are `overview`), so the **Arrows ▾** dropdown in the toolbar can switch each kind on and off (it also shows how each is drawn).

Each field box carries a **set-at badge**: `decl`, `empty at decl`, `ctor`, `late: m()`, `by Other.m` or `never set`.
For fields that are injected late, a **Flow** button highlights the whole lifecycle (injector, setter, field, readers).

**Details pane rule:** every box opens with one plain summary sentence, then the facts.
- The sentence is the author's own first Javadoc sentence (cut at about 110 characters; the full text goes under "Doc:") or, without Javadoc, a generated one: `Holds a Logger.`, `Builds a new SkydioClient.`, `Returns running.`, `A class with 28 fields and 31 methods. Creates VehicleApi, FlightApi and 15 more.`
- Fields add a second short sentence about their life: `Starts empty, filled in later by configureInventoryDiscovery().`
- Below come the bullets (set at, written by, injected by, read by, calls, called by …), `Defined at: file:line`, and the declaration. All text is HTML-escaped, because the pane renders it as HTML.

Arrows are written at the root with slash paths, so a member arrow shows only when both classes are expanded;
collapsed, you see one arrow per class pair. The details pane (click a box) lists callers, callees, writers, readers, and `file:line`.

## Not covered (by design, for now)
Reflection and framework wiring (`@Inject`, Spring…), values flowing through more than one call, and Java 21 pattern
`switch` (the parser recovers; the rest of the file is still read). Hand-added arrows are not preserved on regeneration yet.
