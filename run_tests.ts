/**
 * Test runner — runs every test_*.ts suite and reports an aggregate result.
 *
 * Each suite prints its own PASS/FAIL lines and exits non-zero on failure, so
 * `npm test` fails if any suite fails. Suites are independent processes; we run
 * them sequentially so their output stays readable.
 *
 * Run: npm test   (or   npx tsx run_tests.ts)
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const suites = readdirSync('.')
  .filter((f) => /^test_.*\.ts$/.test(f))
  .sort();

if (suites.length === 0) {
  console.error('No test_*.ts suites found.');
  process.exit(1);
}

let failed = 0;
const failedNames: string[] = [];

for (const suite of suites) {
  console.log(`\n=== ${suite} ===`);
  // Run the suite's file directly with Node + the local tsx loader. This avoids
  // shelling out through `npx` (which is `npx.cmd` on Windows and needs a shell),
  // and avoids PATH quoting issues — it works identically on Windows/macOS/Linux.
  const r = spawnSync(process.execPath, ['--import', 'tsx', suite], {
    encoding: 'utf8',
  });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  // show the suite's own summary line(s): PASS/FAIL rows are already detailed
  const lines = out.trim().split('\n');
  console.log(lines.slice(-1).join('\n') || '(no output)');
  if (r.status !== 0) {
    failed++;
    failedNames.push(suite);
    // surface the failing rows to make CI logs useful
    for (const ln of lines) if (/FAIL|Error|error/.test(ln)) console.log('    ' + ln);
  }
}

console.log(`\n${suites.length - failed}/${suites.length} suites passed`);
if (failed > 0) {
  console.error(`FAILED: ${failedNames.join(', ')}`);
  process.exit(1);
}
