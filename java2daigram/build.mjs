// The generators lay a diagram out as a private tree; this turns that tree into daigram COMMANDS and runs them
// through the engine's own core. The model that is written is therefore the engine's (its shape, its ids, where
// details are stored), every box / arrow / zone is validated the way an edit in the page would be, and a change
// to the model format needs no change here.
//
// tree = { grid:{cols,rows,cell,gap}, boxes:{id:box}, wires:[{from,to,…,row?|path?}], zones:[], desc:{path:details}, flows:[] }
// box  = { n, s, cls, col, row, cw, ch, …box props, sub?:{boxes, zones?, desc?}, ecw?, ech? }   (desc keys: paths from the root, or ids within a sub)
// tree.details (optional) = [[fid, item|undefined, details], …] for list items and arrows: fid "#w3" = the arrow with id w3
//   (arrows get ids w0, w1, … in tree.wires order)
import { loadCore } from '../daigram.mjs';

const RECT = ['col', 'row', 'cw', 'ch'], DESC = ['cat', 'd', 'pts', 'eg', 'code'];
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

export function treeCommands(tree, core = loadCore()) {
  const cmds = [], BOXP = ['n', 's', 'cls', ...core.BOX_PROPS.filter(k => k !== 'ecw' && k !== 'ech')];
  (function level(L, parent) {
    for (const [id, b] of Object.entries(L.boxes || {})) {
      const fid = parent ? parent + '/' + id : id;
      cmds.push({ op: 'addBox', ...(parent ? { parent } : {}), id, ...pick(b, BOXP), ...pick(b, RECT) });
      if (!b.sub) continue;
      // a sized drawing area is set BEFORE its content: the content then keeps the cells the generator gave it
      // (sizing a box that already has content re-bases that content to its top-left corner)
      if (b.ecw || !Object.keys(b.sub.boxes || {}).length) cmds.push({ op: 'addSub', id: fid });
      if (b.ecw) cmds.push({ op: 'setOpenSize', id: fid, cw: b.ecw, ch: b.ech });
      level(b.sub, fid);
    }
    for (const z of L.zones || []) cmds.push({ op: 'addZone', ...(parent ? { parent } : {}), ...pick(z, [...RECT, 'label', 'kind', 'dividers']) });
    for (const [k, d] of Object.entries(L.desc || {})) cmds.push({ op: 'setDesc', id: parent ? parent + '/' + k : k, ...pick(d, DESC) });
  })(tree, '');
  (tree.wires || []).forEach((w, i) => cmds.push({ op: 'addWire', id: 'w' + i, ...w }));
  for (const f of tree.flows || []) cmds.push({ op: 'addFlow', label: f.label, nodes: f.nodes });
  for (const [fid, item, d] of tree.details || []) cmds.push(fid[0] === '#' ? { op: 'setDesc', wire: fid.slice(1), ...pick(d, DESC) }
    : { op: 'setDesc', id: fid, ...(item !== undefined ? { item } : {}), ...pick(d, DESC) });
  return cmds;
}

// Run the tree's commands on an empty diagram with the tree's grid. A refused command is a generator bug: stop and say which.
export function buildRoot(tree, core = loadCore()) {
  const root = core.normRoot({ GRID: { ...tree.grid } });
  for (const c of treeCommands(tree, core)) {
    const r = core.apply(root, c);
    if (!r.ok) throw new Error('java2daigram: the engine refused ' + JSON.stringify(c).slice(0, 300) + ' — ' + r.error);
  }
  return JSON.parse(JSON.stringify(core.serializeDiagram(root)));   // plain objects (the core runs in its own realm)
}
