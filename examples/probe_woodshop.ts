import { solveNodal } from '../src/core/nodal';
// The shop extractor pulls: the three drops are INLETS and the 18" riser after
// the fan is the outlet. flowMode:'exhaust' asks the solver for suction.
const AIR: any = { tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5, scaleMode: 'auto', scaleMin: 0, scaleMax: 2, flowMode: 'exhaust' };

const parts: any[] = [
  { roll: 0, id: 't0', name: 'trunk start', type: 'straight', diameter: 12, length: 60 },
  { roll: 0, id: 'tee1', name: 'Drop 1 (5 ft)', type: 'tee', diameter: 12, branchDiameter: 6, split: 0.3, branchLength: 96, branchAngle: 90, branchEnd: 'open',
    branch: [{ roll: 0, id: 'd1', name: 'Drop 1 - 8 ft 6in', type: 'straight', diameter: 6, length: 96 }] },
  { roll: 0, id: 't1', name: '5 ft span', type: 'straight', diameter: 12, length: 60 },
  { roll: 0, id: 'tee2', name: 'Drop 2 (10 ft)', type: 'tee', diameter: 12, branchDiameter: 6, split: 0.3, branchLength: 96, branchAngle: 90, branchEnd: 'open',
    branch: [{ roll: 0, id: 'd2', name: 'Drop 2 - 8 ft 6in', type: 'straight', diameter: 6, length: 96 }] },
  { roll: 0, id: 't2', name: '5 ft span', type: 'straight', diameter: 12, length: 60 },
  { roll: 0, id: 'tee3', name: 'Drop 3 (15 ft)', type: 'tee', diameter: 12, branchDiameter: 6, split: 0.3, branchLength: 96, branchAngle: 90, branchEnd: 'open',
    branch: [{ roll: 0, id: 'd3', name: 'Drop 3 - 8 ft 6in', type: 'straight', diameter: 6, length: 96 }] },
  { roll: 0, id: 't3', name: 'last 5 ft span', type: 'straight', diameter: 12, length: 60 },
  // Blower at the +X end, then the 18" riser that vents to atmosphere. In an
  // extractor the riser AFTER the fan is the single exhaust outlet; with the fan
  // at the start instead, the airway past it would be a phantom second inlet.
  { roll: 0, id: 'fan', name: 'Blower', type: 'centrifugal', diameter: 12, mode: 'cfm', cfm: 1200, maxCfm: 1800, maxSp: 2 },
  { roll: 0, id: 'riser', name: '18 in exhaust riser (up)', type: 'straight', diameter: 18, length: 96 },
];

const n = solveNodal(parts, AIR);
console.log(`converged=${n.converged} iters=${n.iterations}`);
console.log(`Q=${n.q.toFixed(1)} CFM   requiredSp=${n.requiredSp.toFixed(4)} in.w.g.   maxVel=${n.maxVelocityFpm.toFixed(0)} fpm`);
console.log(`spMin=${n.spMin.toFixed(3)}  spMax=${n.spMax.toFixed(3)}\n`);
console.log('PART'.padEnd(28), 'Q'.padStart(7), 'd'.padStart(8), 'v(fpm)'.padStart(8), 'sp in->out'.padStart(19), 'leg');
for (const e of n.edges) {
  console.log(
    String(e.part.name).slice(0, 27).padEnd(28),
    Math.abs(e.q).toFixed(1).padStart(7),
    `${e.dIn}/${e.dOut}`.padStart(8),
    Math.max(e.vIn, e.vOut).toFixed(0).padStart(8),
    `${e.spIn.toFixed(3)} -> ${e.spOut.toFixed(3)}`.padStart(19),
    e.teeLeg ?? ''
  );
}
console.log('\nwarnings:');
for (const w of n.warnings) console.log('  -', w);
