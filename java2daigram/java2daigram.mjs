#!/usr/bin/env node
// java2daigram — Java source tree → daigram source (x.daigram.json), optionally built to x.html
//
//   node java2daigram.mjs <src-dir>... -o out.daigram.json [--title T] [--no-reads] [--crc] [--build] [--exclude REGEX]
//   node java2daigram.mjs <src-dir>... -o out.daigram.json --seq Class.method [--depth N] [--build]   (sequence diagram)
//
// Directories are scanned for *.java (src/test, target and node_modules are skipped unless --exclude overrides).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractJava, summarize } from './extract.mjs';
import { emitDaigram } from './emit.mjs';
import { emitSequence } from './seq.mjs';
import { emitPackages } from './packages.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2); const dirs = []; const o = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-o') o.out = args[++i]; else if (a === '--title') o.title = args[++i]; else if (a === '--no-reads') o.hideReads = true;
  else if (a === '--build') o.build = true; else if (a === '--crc') o.crc = true; else if (a === '--seq') o.seq = args[++i]; else if (a === '--packages') o.packages = true; else if (a === '--desc') o.desc = args[++i]; else if (a === '--todo') o.todo = args[++i]; else if (a === '--depth') o.depth = +args[++i]; else if (a === '--only') o.only = args[++i].split(','); else if (a === '--exclude') o.exclude = new RegExp(args[++i]); else if (a === '--model') o.model = args[++i];
  else if (a.startsWith('-')) { console.error('unknown option ' + a); process.exit(2); } else dirs.push(a);
}
if (!dirs.length || !o.out) { console.error('usage: java2daigram.mjs <src-dir>... -o out.daigram.json [--only A,B] [--title T] [--no-reads] [--crc] [--seq Class.method [--depth N]] [--build] [--exclude REGEX] [--model model.json]'); process.exit(2); }
const model = await extractJava(dirs.map(d => path.resolve(d)), o.exclude ? { exclude: o.exclude } : {});
if (o.only) {   // focus view: just these top-level classes (and their nested types) + the edges among them
  const keep = new Set(model.types.filter(t => !t.outer && o.only.includes(t.simple)).map(t => t.fqn));
  const inKept = fqn => { let t = model.types.find(x => x.fqn === fqn); while (t && t.outer) t = model.types.find(x => x.fqn === t.outer); return t && keep.has(t.fqn); };
  if (!keep.size) { console.error('--only matched no top-level class'); process.exit(2); }
  model.types = model.types.filter(t => inKept(t.fqn)); model.edges = model.edges.filter(e => inKept(e.from.t) && inKept(e.to.t));
  for (const t of model.types) { t.extends = t.extends.filter(inKept); t.implements = t.implements.filter(inKept); }
}
const s = summarize(model); console.error(`extracted ${s.types} types, ${s.fields} fields, ${s.methods} methods; edges ${JSON.stringify(s.edges)}`);
if (o.model) fs.writeFileSync(o.model, JSON.stringify(model, (k, v) => (k.startsWith('_') || k === 'node' || k === 'body' || k.endsWith('Node') || k === 'init' && v && v.node ? (k === 'init' ? { kind: v.kind } : undefined) : v), 1));
const src = o.packages ? emitPackages(model, { title: o.title || path.basename(path.resolve(dirs[0])), roots: dirs.map(d => path.resolve(d)), desc: o.desc ? JSON.parse(fs.readFileSync(o.desc, 'utf8')) : {} })
  : o.seq ? emitSequence(model, { entry: o.seq, depth: o.depth || 4, title: o.title })
  : emitDaigram(model, { title: o.title || path.basename(path.resolve(dirs[0])), hideReads: o.hideReads, crc: o.crc });
if (src.stats) { console.error('package map: ' + JSON.stringify({ ...src.stats, wildcardImports: src.stats.wildcardImports.length })); delete src.stats; if (o.todo) fs.writeFileSync(o.todo, JSON.stringify(src.todo, null, 1)); delete src.todo; }
fs.writeFileSync(o.out, JSON.stringify(src, null, 1));
console.error('wrote ' + o.out);
if (o.build) { const r = spawnSync('node', [path.join(here, '..', 'daigram.mjs'), 'build', o.out], { stdio: 'inherit' }); process.exit(r.status ?? 0); }
