import { solveNodal } from '../src/core/nodal';
const P = (o: any) => ({ roll: 0, ...o });

function run(mode: 'supply' | 'exhaust', label: string) {
  const AIR: any = {
    tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5,
    scaleMode: 'auto', scaleMin: 0, scaleMax: 2, flowMode: mode,
  };
  // Woodshop extractor: three 8 ft drops on a 20 ft trunk, fan at the far end.
  const parts: any[] = [
    P({ id: 't0', name: 'trunk start', type: 'straight', diameter: 12, length: 60 }),
    P({ id: 'tee1', name: 'Drop 1', type: 'tee', diameter: 12, branchDiameter: 6, split: 0.3,
        branchLength: 96, branchAngle: 90, branchEnd: 'open',
        branch: [P({ id: 'd1', name: 'drop1', type: 'straight', diameter: 6, length: 96 })] }),
    P({ id: 't1', name: 'span', type: 'straight', diameter: 12, length: 60 }),
    P({ id: 'tee2', name: 'Drop 2', type: 'tee', diameter: 12, branchDiameter: 6, split: 0.3,
        branchLength: 96, branchAngle: 90, branchEnd: 'open',
        branch: [P({ id: 'd2', name: 'drop2', type: 'straight', diameter: 6, length: 96 })] }),
    P({ id: 't2', name: 'span2', type: 'straight', diameter: 12, length: 60 }),
    P({ id: 'tee3', name: 'Drop 3', type: 'tee', diameter: 12, branchDiameter: 6, split: 0.3,
        branchLength: 96, branchAngle: 90, branchEnd: 'open',
        branch: [P({ id: 'd3', name: 'drop3', type: 'straight', diameter: 6, length: 96 })] }),
    P({ id: 't3', name: 'span3', type: 'straight', diameter: 12, length: 60 }),
    P({ id: 'fan', name: 'Extractor', type: 'centrifugal', diameter: 12, mode: 'cfm',
        cfm: 1200, maxCfm: 1800, maxSp: 2.0 }),
  ];
  const n = solveNodal(parts, AIR);
  console.log(`\n=== ${label} (mode=${mode}) ===`);
  console.log(`converged=${n.converged}  Q=${n.q.toFixed(1)} CFM  requiredSp=${n.requiredSp.toFixed(4)}`);
  for (const e of n.edges) {
    if (/^drop/.test(e.part.name)) {
      console.log(`  ${String(e.part.name).padEnd(8)} q=${Math.abs(e.q).toFixed(1).padStart(7)} CFM  spIn=${e.spIn.toFixed(3)}  spOut=${e.spOut.toFixed(3)}`);
    }
  }
  const dropTotal = n.edges.filter((e) => /^drop/.test(e.part.name))
    .reduce((s, e) => s + Math.abs(e.q), 0);
  console.log(`  drops total = ${dropTotal.toFixed(1)} CFM  (${(dropTotal / n.q * 100).toFixed(0)}% of trunk flow)`);
  return { n, dropTotal };
}

const sup = run('supply', 'as a BLOWER (old behaviour)');
const exh = run('exhaust', 'as an EXTRACTOR (suction)');
console.log(`\nsupply captures ${sup.dropTotal.toFixed(0)} CFM from the drops; exhaust captures ${exh.dropTotal.toFixed(0)} CFM`);
