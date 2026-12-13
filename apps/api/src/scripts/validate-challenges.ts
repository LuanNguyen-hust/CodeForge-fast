import path from 'node:path';
import type { ChallengeRubricV2 } from '@codeforge/shared-types';
import { discoverChallengesFromDisk } from './seed-challenges';

async function main(): Promise<void> {
  const targetDir =
    process.argv[2] ??
    process.env.CHALLENGES_ROOT ??
    path.resolve(__dirname, '../../../../challenges');

  const absDir = path.resolve(targetDir);
  const discovered = await discoverChallengesFromDisk(absDir);

  if (discovered.length === 0) {
    throw new Error(`No challenges found under ${absDir}`);
  }

  console.log(`Validated ${discovered.length} challenge(s) against Rubric v2.0 in ${absDir}:`);
  for (const ch of discovered) {
    const rubric = ch.rootCauseRubric as unknown as ChallengeRubricV2;
    const c = rubric.calibration;
    console.log(
      `  [PASS] ${ch.slug.padEnd(24)} ${ch.difficulty.padEnd(7)} ` +
        `D=${c.d1_diagnostic_distance}/${c.d2_state_complexity}/${c.d3_constraint_tension}/${c.d4_solution_openness} ` +
        `(${c.total_difficulty_score}/16)  time=${c.target_minutes}m (expert=${c.expert_baseline_minutes}m)  ` +
        `invariants=${rubric.invariants.length}  paths=${rubric.valid_solution_paths.length}`
    );
  }
}

main().catch((err) => {
  console.error('Rubric v2.0 validation FAILED:\n', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
