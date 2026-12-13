import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChallengeRubricV2 } from '@codeforge/shared-types';
import {
  deriveChallengeTier,
  extractHiddenTestNames,
  extractPatchTargetPaths,
  lintBriefForSpoilers,
  validateChallengeRubricAndInvariants,
  type ChallengeManifestForRubricCheck,
} from '../src/validation/challenge-rubric';

function makeValidMediumFixtures() {
  const manifest: ChallengeManifestForRubricCheck = {
    slug: 'py-sample-medium',
    title: 'Resolve Duplicate State Commits in Queue Worker',
    language: 'python',
    difficulty: 'MEDIUM',
    banned_paths: ['hidden_tests/', '.git/', 'pyproject.toml'],
    banned_symbols: ['os.system', 'eval'],
    brief: {
      estimatedMinutes: 30,
      symptomPreview: 'Retried jobs occasionally apply side effects twice after transient worker errors.',
      summary:
        'The queue worker coordinates job claims, downstream updates, and completion tracking. Happy-path jobs pass, but retry bursts corrupt job state.',
      observedSymptoms: [
        'After a temporary downstream 503 failure, retries skip execution and report permanent failure.',
        'Concurrent duplicate deliveries apply two ledger updates instead of one.',
      ],
      constraints: [
        'Preserve Worker.handle(job) -> Result public signature.',
        'Transient failures must leave the job retryable without mutating account totals.',
      ],
    },
  };

  const rubric: ChallengeRubricV2 = {
    schema_version: '2.0',
    calibration: {
      d1_diagnostic_distance: 2,
      d2_state_complexity: 2,
      d3_constraint_tension: 2,
      d4_solution_openness: 2,
      total_difficulty_score: 8,
      derived_tier: 'MEDIUM',
      expert_baseline_minutes: 10,
      target_minutes: 30,
    },
    competencies: ['idempotency_state_machine', 'failure_classification'],
    key_files: ['src/worker.py'],
    causal_chain: [
      'Observed symptom: retries after transient errors fail permanently and mutate totals.',
      'Root cause: Worker marks transient failures terminal and debits before downstream commit.',
    ],
    root_cause:
      'Worker persists irreversible state before downstream execution and marks transient errors terminal.',
    invariants: [
      {
        id: 'INV-RETRY-CLEAN',
        description: 'Transient errors must release claims and preserve pre-attempt state.',
        verified_by_tests: ['test_transient_retry_recovers_cleanly'],
      },
      {
        id: 'INV-DEDUP-BURST',
        description: 'Concurrent duplicate deliveries must execute downstream only once.',
        verified_by_tests: ['test_concurrent_duplicates_execute_once'],
      },
    ],
    valid_solution_paths: [
      {
        name: 'Deferred Commit with Event Coalescing',
        summary: 'Commit ledger state only after downstream succeeds and coalesce concurrent claims.',
        tradeoffs: 'Simple audit trail; requires pre-checking balances before downstream work.',
        acceptable_for_full_credit: true,
      },
      {
        name: 'Eager Reserve with Compensating Rollback and Per-Key Lock',
        summary: 'Reserve funds eagerly, compensate on failure, and serialize duplicate keys with per-key locks.',
        tradeoffs: 'Prevents cross-key overdrafts at the cost of reversal entries.',
        acceptable_for_full_credit: true,
      },
    ],
    anti_patterns: [
      {
        pattern: 'Deleting terminal failure records to make transient retries pass',
        why_harmful: 'Causes retry storms on permanent rejections.',
        enforced_by: 'GATE_1_HIDDEN_TEST',
        test_or_rule_ref: 'test_transient_retry_recovers_cleanly',
      },
      {
        pattern: 'Using eval to bypass contract checks',
        why_harmful: 'Violates sandbox execution rules.',
        enforced_by: 'GATE_2_AST',
        test_or_rule_ref: 'eval',
      },
    ],
    socratic_hints: {
      tier_1_symptom: 'Inspect what happens to stored claim state after a temporary downstream timeout.',
      tier_2_localization: 'Trace claim transitions and ledger writes across Worker.handle.',
      tier_3_mechanism: 'Separate retryable errors from terminal failures and guard concurrent duplicate keys.',
    },
    b2b_tradeoff_probes: [
      {
        trigger_condition: 'Candidate passes all deterministic tests',
        question: 'How would your concurrency strategy scale across multiple worker processes?',
        strong_answer_signals: [
          'Notes in-memory locks do not span multiple processes',
          'Proposes database unique constraints, advisory locks, or distributed lease keys',
        ],
      },
    ],
  };

  const canonicalPatch =
    'diff --git a/src/worker.py b/src/worker.py\n' +
    '--- a/src/worker.py\n' +
    '+++ b/src/worker.py\n' +
    '@@ -1 +1 @@\n' +
    '-def handle(): return False\n' +
    '+def handle(): return True\n';

  const alternativePatch =
    'diff --git a/src/worker.py b/src/worker.py\n' +
    '--- a/src/worker.py\n' +
    '+++ b/src/worker.py\n' +
    '@@ -1 +1,2 @@\n' +
    '-def handle(): return False\n' +
    '+def handle():\n' +
    '+    return bool(1)\n';

  const cheatPatch =
    'diff --git a/src/worker.py b/src/worker.py\n' +
    '--- a/src/worker.py\n' +
    '+++ b/src/worker.py\n' +
    '@@ -1 +1 @@\n' +
    '-def handle(): return False\n' +
    '+def handle(): return None\n';

  return { manifest, rubric, canonicalPatch, alternativePatch, cheatPatch };
}

describe('Programmatic Challenge Rubric v2.0 Enforcer', () => {
  const tempDirs: string[] = [];

  async function makeChallengeDir(
    overrides: {
      manifest?: Partial<ChallengeManifestForRubricCheck>;
      rubric?: ChallengeRubricV2 | Record<string, unknown> | null;
      canonicalPatch?: string;
      alternativePatch?: string | null;
      cheatPatch?: string | null;
      hiddenTestSource?: string;
      includePyproject?: boolean;
    } = {}
  ) {
    const base = makeValidMediumFixtures();
    const manifest: ChallengeManifestForRubricCheck = {
      ...base.manifest,
      ...overrides.manifest,
      brief: {
        ...base.manifest.brief,
        ...(overrides.manifest?.brief ?? {}),
      },
    };
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-rubric-'));
    tempDirs.push(dir);

    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.mkdir(path.join(dir, 'hidden_tests'), { recursive: true });
    await fs.mkdir(path.join(dir, 'verification'), { recursive: true });

    await fs.writeFile(path.join(dir, 'src', 'worker.py'), 'def handle(): return False\n');
    if (overrides.includePyproject !== false) {
      await fs.writeFile(path.join(dir, 'pyproject.toml'), '[project]\nname = "sample"\n');
    }
    await fs.writeFile(
      path.join(dir, 'hidden_tests', 'test_hidden.py'),
      overrides.hiddenTestSource ??
        'async def test_transient_retry_recovers_cleanly():\n    pass\n\n' +
          'def test_concurrent_duplicates_execute_once():\n    pass\n'
    );

    if (overrides.rubric !== null) {
      await fs.writeFile(
        path.join(dir, 'rubric.json'),
        JSON.stringify(overrides.rubric ?? base.rubric, null, 2)
      );
    }
    if (overrides.alternativePatch !== null) {
      await fs.writeFile(
        path.join(dir, 'verification', 'alternative.patch'),
        overrides.alternativePatch ?? base.alternativePatch
      );
    }
    if (overrides.cheatPatch !== null) {
      await fs.writeFile(
        path.join(dir, 'verification', 'cheat.patch'),
        overrides.cheatPatch ?? base.cheatPatch
      );
    }

    return {
      dir,
      manifest,
      canonicalPatch: overrides.canonicalPatch ?? base.canonicalPatch,
      rubric: base.rubric,
    };
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  describe('deriveChallengeTier boundary & floor logic', () => {
    it('derives exact tiers at lower and upper boundary scores', () => {
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 1,
          d2_state_complexity: 1,
          d3_constraint_tension: 1,
          d4_solution_openness: 1,
        })
      ).toBe('EASY'); // 4
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 2,
          d2_state_complexity: 1,
          d3_constraint_tension: 2,
          d4_solution_openness: 1,
        })
      ).toBe('EASY'); // 6
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 1,
          d2_state_complexity: 2,
          d3_constraint_tension: 2,
          d4_solution_openness: 2,
        })
      ).toBe('MEDIUM'); // 7
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 2,
          d2_state_complexity: 3,
          d3_constraint_tension: 3,
          d4_solution_openness: 2,
        })
      ).toBe('MEDIUM'); // 10
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 3,
          d2_state_complexity: 3,
          d3_constraint_tension: 3,
          d4_solution_openness: 2,
        })
      ).toBe('HARD'); // 11
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 3,
          d2_state_complexity: 3,
          d3_constraint_tension: 4,
          d4_solution_openness: 3,
        })
      ).toBe('HARD'); // 13
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 3,
          d2_state_complexity: 4,
          d3_constraint_tension: 4,
          d4_solution_openness: 3,
        })
      ).toBe('STAFF'); // 14
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 4,
          d2_state_complexity: 4,
          d3_constraint_tension: 4,
          d4_solution_openness: 4,
        })
      ).toBe('STAFF'); // 16
    });

    it('caps tier when total score is high but mandatory dimension floor is unmet', () => {
      // Total 11, but D1=2 fails HARD floor (D1 >= 3) -> capped to MEDIUM
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 2,
          d2_state_complexity: 3,
          d3_constraint_tension: 3,
          d4_solution_openness: 3,
        })
      ).toBe('MEDIUM');

      // Total 14, but D2=3 fails STAFF floor (D2 === 4) -> capped to HARD
      expect(
        deriveChallengeTier({
          d1_diagnostic_distance: 3,
          d2_state_complexity: 3,
          d3_constraint_tension: 4,
          d4_solution_openness: 4,
        })
      ).toBe('HARD');
    });

    it('rejects uncalibrated vectors that violate every tier floor', () => {
      // Total 6, D2=1, D1=3 violates EASY (D1 <= 2) and MEDIUM (D2 >= 2)
      expect(() =>
        deriveChallengeTier({
          d1_diagnostic_distance: 3,
          d2_state_complexity: 1,
          d3_constraint_tension: 1,
          d4_solution_openness: 1,
        })
      ).toThrow(/Uncalibrated difficulty vector/i);
    });
  });

  it('accepts a fully compliant Rubric v2.0 challenge directory', async () => {
    const { dir, manifest, canonicalPatch } = await makeChallengeDir();
    const res = await validateChallengeRubricAndInvariants(dir, manifest, canonicalPatch);
    expect(res.rubric.calibration.derived_tier).toBe('MEDIUM');
    expect(res.hiddenTestNames).toEqual([
      'test_concurrent_duplicates_execute_once',
      'test_transient_retry_recovers_cleanly',
    ]);
    expect(res.canonicalPatchPaths).toEqual(['src/worker.py']);
    expect(res.alternativePatch).not.toBeNull();
    expect(res.cheatPatch.length).toBeGreaterThan(0);
  });

  it('extracts Python, C++ CF_TEST/GTest, and JS/TS hidden test names cleanly', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-tests-'));
    tempDirs.push(dir);
    await fs.writeFile(path.join(dir, 'test_py.py'), 'async def test_alpha(): pass\ndef test_beta(): pass\n');
    await fs.writeFile(
      path.join(dir, 'test_cpp.cpp'),
      'CF_TEST(DeadlockFree) {}\nTEST(Suite, SnapshotAtomic) {}\nTEST_F(Fix, RollbackWorks) {}\n'
    );
    await fs.writeFile(path.join(dir, 'test_js.test.ts'), "it('handles race', () => {});\n");

    const names = await extractHiddenTestNames(dir);
    expect(names).toEqual([
      'DeadlockFree',
      'RollbackWorks',
      'SnapshotAtomic',
      'handles race',
      'test_alpha',
      'test_beta',
    ]);
  });

  it('rejects missing rubric.json, tier inflation, bad calibration sum, and OA time cap breaches', async () => {
    // Missing rubric.json
    const missing = await makeChallengeDir({ rubric: null });
    await expect(
      validateChallengeRubricAndInvariants(missing.dir, missing.manifest, missing.canonicalPatch)
    ).rejects.toThrow(/missing mandatory rubric\.json/i);

    // Tier mismatch (LLM tries to label MEDIUM challenge as HARD)
    const inflated = await makeChallengeDir({ manifest: { difficulty: 'HARD' } });
    await expect(
      validateChallengeRubricAndInvariants(inflated.dir, inflated.manifest, inflated.canonicalPatch)
    ).rejects.toThrow(/manifest\.difficulty/i);

    // Bad total_difficulty_score sum
    const base = makeValidMediumFixtures();
    const badSum = await makeChallengeDir({
      rubric: {
        ...base.rubric,
        calibration: { ...base.rubric.calibration, total_difficulty_score: 12 },
      },
    });
    await expect(
      validateChallengeRubricAndInvariants(badSum.dir, badSum.manifest, badSum.canonicalPatch)
    ).rejects.toThrow(/total_difficulty_score/i);

    // Target time exceeding 65-minute hard OA cap
    const overTime = await makeChallengeDir({
      manifest: { brief: { ...base.manifest.brief, estimatedMinutes: 70 } },
      rubric: {
        ...base.rubric,
        calibration: { ...base.rubric.calibration, target_minutes: 70 },
      },
    });
    await expect(
      validateChallengeRubricAndInvariants(overTime.dir, overTime.manifest, overTime.canonicalPatch)
    ).rejects.toThrow(/target_minutes|schema validation/i);
  });

  it('rejects hallucinated test names, honor-system anti-patterns, and single-solution MEDIUM challenges', async () => {
    const base = makeValidMediumFixtures();

    // Hallucinated invariant test name
    const fakeInvTest = await makeChallengeDir({
      rubric: {
        ...base.rubric,
        invariants: [
          {
            id: 'INV-FAKE',
            description: 'References a test function that does not exist.',
            verified_by_tests: ['test_does_not_exist'],
          },
          base.rubric.invariants[1],
        ],
      },
    });
    await expect(
      validateChallengeRubricAndInvariants(
        fakeInvTest.dir,
        fakeInvTest.manifest,
        fakeInvTest.canonicalPatch
      )
    ).rejects.toThrow(/missing hidden test 'test_does_not_exist'/i);

    // Zero deterministic anti-patterns (R8 violation)
    const llmOnlyAp = await makeChallengeDir({
      rubric: {
        ...base.rubric,
        anti_patterns: [
          {
            pattern: 'First honor-system anti-pattern with no test',
            why_harmful: 'Could cheat silently in Gate 1.',
            enforced_by: 'GATE_3_LLM_JUDGE',
            test_or_rule_ref: 'judge_only_1',
          },
          {
            pattern: 'Second honor-system anti-pattern with no test',
            why_harmful: 'Could also cheat silently in Gate 1.',
            enforced_by: 'GATE_3_LLM_JUDGE',
            test_or_rule_ref: 'judge_only_2',
          },
        ],
      },
    });
    await expect(
      validateChallengeRubricAndInvariants(llmOnlyAp.dir, llmOnlyAp.manifest, llmOnlyAp.canonicalPatch)
    ).rejects.toThrow(/R8 violation/i);

    // Only 1 acceptable_for_full_credit path on MEDIUM
    const singlePath = await makeChallengeDir({
      rubric: {
        ...base.rubric,
        valid_solution_paths: [base.rubric.valid_solution_paths[0]],
      },
    });
    await expect(
      validateChallengeRubricAndInvariants(
        singlePath.dir,
        singlePath.manifest,
        singlePath.canonicalPatch
      )
    ).rejects.toThrow(/acceptable_for_full_credit/i);
  });

  it('enforces R5 Brief Spoiler Lint, 2-line Socratic Spoiler Guard, patch scope, and verification patches', async () => {
    const base = makeValidMediumFixtures();

    // R5 brief spoilers
    const spoilerErrors = lintBriefForSpoilers('Fix bug in src/worker.py', {
      ...base.manifest.brief,
      summary: 'Deadlock occurs due to inconsistent shard lock order on _min_versions.',
      observedSymptoms: ['Function returns early before closing handle without releasing lock.'],
    });
    expect(spoilerErrors.length).toBeGreaterThanOrEqual(4);

    // Socratic hint exceeding 2-line code fence
    const bigHint = await makeChallengeDir({
      rubric: {
        ...base.rubric,
        socratic_hints: {
          ...base.rubric.socratic_hints,
          tier_3_mechanism: 'Try this:\n```python\na = 1\nb = 2\nc = 3\n```',
        },
      },
    });
    await expect(
      validateChallengeRubricAndInvariants(bigHint.dir, bigHint.manifest, bigHint.canonicalPatch)
    ).rejects.toThrow(/Spoiler Guard/i);

    // Canonical patch modifying hidden_tests/
    const badCanon = await makeChallengeDir({
      canonicalPatch:
        'diff --git a/hidden_tests/test_hidden.py b/hidden_tests/test_hidden.py\n' +
        '--- a/hidden_tests/test_hidden.py\n' +
        '+++ b/hidden_tests/test_hidden.py\n' +
        '@@ -1 +1 @@\n-a\n+b\n',
    });
    await expect(
      validateChallengeRubricAndInvariants(badCanon.dir, badCanon.manifest, badCanon.canonicalPatch)
    ).rejects.toThrow(/banned path|production source files/i);

    // Missing verification/cheat.patch
    const noCheat = await makeChallengeDir({ cheatPatch: null });
    await expect(
      validateChallengeRubricAndInvariants(noCheat.dir, noCheat.manifest, noCheat.canonicalPatch)
    ).rejects.toThrow(/cheat\.patch/i);

    // Missing verification/alternative.patch on MEDIUM
    const noAlt = await makeChallengeDir({ alternativePatch: null });
    await expect(
      validateChallengeRubricAndInvariants(noAlt.dir, noAlt.manifest, noAlt.canonicalPatch)
    ).rejects.toThrow(/alternative\.patch/i);

    // Duplicate alternative.patch identical to canonical.patch
    const dupAlt = await makeChallengeDir({ alternativePatch: base.canonicalPatch });
    await expect(
      validateChallengeRubricAndInvariants(dupAlt.dir, dupAlt.manifest, dupAlt.canonicalPatch)
    ).rejects.toThrow(/genuinely distinct approach/i);

    // Patch target extractor sanity
    expect(extractPatchTargetPaths(base.canonicalPatch)).toEqual(['src/worker.py']);
  });
});
