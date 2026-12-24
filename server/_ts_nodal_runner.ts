/**
 * TS side of the cross-language comparison (driven by compare_solvers.py).
 *
 *   npx tsx server/_ts_nodal_runner.ts nets.json
 *
 * Reads [{name, parts, air}], solves each with solveNetworkFull (which routes
 * tee/wye/damper/cap runs to the nodal solver) and prints one JSON line per
 * network: q, requiredSp, availableSp, totalLoss, per-part losses, and the raw
 * nodal edge flows (real parts plus the synthetic through/branch legs).
 */
import { readFileSync } from 'node:fs';
import { solveNetworkFull } from '../src/core/solver';
import { solveNodal } from '../src/core/nodal';
import type { AirSettings, Part } from '../src/core/types';

const nets = JSON.parse(readFileSync(process.argv[2], 'utf8')) as Array<{
  name: string;
  parts: Part[];
  air: AirSettings;
}>;

for (const n of nets) {
  const r = solveNetworkFull(n.parts, n.air);
  const nodal = solveNodal(n.parts, n.air);
  console.log(
    JSON.stringify({
      name: n.name,
      q: r.q,
      requiredSp: r.requiredSp,
      availableSp: r.availableSp,
      totalLoss: r.totalLoss,
      warnings: r.warnings,
      parts: r.parts.map((p: any) => ({ id: p.id, type: p.type, loss: p.loss, k: p.k, v: p.velocityFpm })),
      edges: nodal.edges.map((e: any) => ({
        id: e.part.id,
        leg: e.teeLeg ?? null,
        q: e.q,
        loss: e.loss,
      })),
    })
  );
}
