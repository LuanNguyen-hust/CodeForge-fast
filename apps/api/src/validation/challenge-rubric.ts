import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type {
  ChallengeBrief,
  ChallengeCalibration,
  ChallengeDifficulty,
  ChallengeRubricV2,
} from '@codeforge/shared-types';

const DimensionScoreSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);

export const ChallengeCalibrationSchema: z.ZodType<ChallengeCalibration> = z.object({
  d1_diagnostic_distance: DimensionScoreSchema,
  d2_state_complexity: DimensionScoreSchema,
  d3_constraint_tension: DimensionScoreSchema,
  d4_solution_openness: DimensionScoreSchema,
  total_difficulty_score: z.number().int().min(4).max(16),
  derived_tier: z.enum(['EASY', 'MEDIUM', 'HARD', 'STAFF']),
  expert_baseline_minutes: z.number().int().min(3).max(25),
  target_minutes: z.number().int().min(10).max(65),
});

export const ChallengeRubricV2Schema: z.ZodType<ChallengeRubricV2> = z.object({
  schema_version: z.literal('2.0'),
  calibration: ChallengeCalibrationSchema,
  competencies: z.array(z.string().trim().min(2)).min(1),
  key_files: z.array(z.string().trim().min(1)).min(1),
  causal_chain: z.array(z.string().trim().min(10)).min(1),
  root_cause: z.string().trim().min(20),
  invariants: z
    .array(
      z.object({
        id: z.string().trim().regex(/^INV-[A-Z0-9_-]+$/),
        description: z.string().trim().min(15),
        verified_by_tests: z.array(z.string().trim().min(1)).min(1),
      })
    )
    .min(1),
  valid_solution_paths: z
    .array(
      z.object({
        name: z.string().trim().min(3),
        summary: z.string().trim().min(15),
        tradeoffs: z.string().trim().min(10),
        acceptable_for_full_credit: z.boolean(),
      })
    )
    .min(1),
  anti_patterns: z
    .array(
      z.object({
        pattern: z.string().trim().min(10),
        why_harmful: z.string().trim().min(10),
        enforced_by: z.enum(['GATE_1_HIDDEN_TEST', 'GATE_2_AST', 'GATE_3_LLM_JUDGE']),
        test_or_rule_ref: z.string().trim().min(1),
      })
    )
    .min(1),
  socratic_hints: z.object({
    tier_1_symptom: z.string().trim().min(15),
    tier_2_localization: z.string().trim().min(15),
    tier_3_mechanism: z.string().trim().min(15),
  }),
  b2b_tradeoff_probes: z
    .array(
      z.object({
        trigger_condition: z.string().trim().min(5),
        question: z.string().trim().min(15),
        strong_answer_signals: z.array(z.string().trim().min(8)).min(2),
      })
    )
    .min(1),
});

interface TierPolicy {
  expertMin: number;
  expertMax: number;
  targetMin: number;
  targetMax: number;
  minCompetencies: number;
  minCausalSteps: number;
  minInvariants: number;
  minFullCreditPaths: number;
  minAntiPatterns: number;
  minTradeoffProbes: number;
  requireAlternativePatch: boolean;
}

const TIER_POLICIES: Record<ChallengeDifficulty, TierPolicy> = {
  EASY: {
    expertMin: 3,
    expertMax: 8,
    targetMin: 12,
    targetMax: 25,
    minCompetencies: 1,
    minCausalSteps: 1,
    minInvariants: 1,
    minFullCreditPaths: 1,
    minAntiPatterns: 1,
    minTradeoffProbes: 1,
    requireAlternativePatch: false,
  },
  MEDIUM: {
    expertMin: 7,
    expertMax: 14,
    targetMin: 20,
    targetMax: 40,
    minCompetencies: 2,
    minCausalSteps: 2,
    minInvariants: 2,
    minFullCreditPaths: 2,
    minAntiPatterns: 2,
    minTradeoffProbes: 1,
    requireAlternativePatch: true,
  },
  HARD: {
    expertMin: 11,
    expertMax: 20,
    targetMin: 35,
    targetMax: 55,
    minCompetencies: 2,
    minCausalSteps: 2,
    minInvariants: 3,
    minFullCreditPaths: 2,
    minAntiPatterns: 2,
    minTradeoffProbes: 2,
    requireAlternativePatch: true,
  },
  STAFF: {
    expertMin: 15,
    expertMax: 25,
    targetMin: 45,
    targetMax: 65,
    minCompetencies: 2,
    minCausalSteps: 2,
    minInvariants: 3,
    minFullCreditPaths: 2,
    minAntiPatterns: 2,
    minTradeoffProbes: 2,
    requireAlternativePatch: true,
  },
};

export function deriveChallengeTier(
  c: Pick<
    ChallengeCalibration,
    'd1_diagnostic_distance' | 'd2_state_complexity' | 'd3_constraint_tension' | 'd4_solution_openness'
  >
): ChallengeDifficulty {
  const total =
    c.d1_diagnostic_distance +
    c.d2_state_complexity +
    c.d3_constraint_tension +
    c.d4_solution_openness;

  if (
    total >= 14 &&
    c.d1_diagnostic_distance >= 3 &&
    c.d2_state_complexity === 4 &&
    c.d3_constraint_tension >= 3 &&
    c.d4_solution_openness >= 3
  ) {
    return 'STAFF';
  }
  if (
    total >= 11 &&
    c.d1_diagnostic_distance >= 3 &&
    c.d2_state_complexity >= 3 &&
    c.d3_constraint_tension >= 3 &&
    c.d4_solution_openness >= 2
  ) {
    return 'HARD';
  }
  if (
    total >= 7 &&
    c.d2_state_complexity >= 2 &&
    c.d3_constraint_tension >= 2 &&
    c.d4_solution_openness >= 2
  ) {
    return 'MEDIUM';
  }
  if (
    total >= 4 &&
    total <= 6 &&
    c.d2_state_complexity === 1 &&
    c.d1_diagnostic_distance <= 2 &&
    c.d3_constraint_tension <= 2
  ) {
    return 'EASY';
  }

  throw new Error(
    `Uncalibrated difficulty vector (${c.d1_diagnostic_distance}/${c.d2_state_complexity}/${c.d3_constraint_tension}/${c.d4_solution_openness}, total=${total}): does not satisfy any tier floor invariants`
  );
}

export interface ChallengeManifestForRubricCheck {
  slug: string;
  title: string;
  language: string;
  difficulty: ChallengeDifficulty;
  banned_paths: string[];
  banned_symbols: string[];
  brief: ChallengeBrief;
}

export interface RubricValidationResult {
  rubric: ChallengeRubricV2;
  hiddenTestNames: string[];
  canonicalPatchPaths: string[];
  alternativePatch: string | null;
  cheatPatch: string;
}

const BRIEF_SPOILER_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bhidden_tests\b/i, reason: 'references hidden_tests' },
  { pattern: /\bcanonical\.patch\b/i, reason: 'references canonical.patch' },
  { pattern: /\brubric\.json\b/i, reason: 'references rubric.json' },
  { pattern: /\bverification\//i, reason: 'references verification/' },
  {
    pattern: /\b_[a-z][a-z0-9_]{2,}\b/,
    reason: 'leaks private underscore-prefixed identifier',
  },
  {
    pattern: /\b[a-z][a-z0-9_]{2,}_\b/,
    reason: 'leaks private trailing-underscore C++ member identifier',
  },
  { pattern: /\bdebit_unchecked\b/, reason: 'leaks internal unchecked helper' },
  { pattern: /\bactive_leases\b/, reason: 'leaks internal pool lease field' },
  { pattern: /\bdue to inconsistent\b/i, reason: 'spoils root cause mechanism' },
  { pattern: /\binconsistent shard lock order/i, reason: 'spoils lock-ordering root cause' },
  { pattern: /\breturns? early before\b/i, reason: 'spoils early-return root cause' },
  { pattern: /\bwithout releasing\b/i, reason: 'spoils missing release root cause' },
  { pattern: /\bwithout rollback\b/i, reason: 'spoils missing rollback root cause' },
  { pattern: /\bmissing\s+(?:a\s+)?(?:try\/)?finally\b/i, reason: 'spoils try/finally fix' },
  {
    pattern: /\bforgets? to (?:call|release|unlock|close)\b/i,
    reason: 'spoils exact missing call',
  },
  { pattern: /\blocks? one shard at a time\b/i, reason: 'spoils snapshot locking mechanism' },
  {
    pattern: /\bcoalesce(?:s|ing)? into (?:an? )?(?:older |stale )?pre-write\b/i,
    reason: 'spoils SingleFlight pre-write coalescing root cause',
  },
  { pattern: /\bfencing versions?\b/i, reason: 'spoils version-fencing fix mechanism' },
  { pattern: /\bpropagates?\s+CancelledError\b/i, reason: 'spoils exact CancelledError mechanism' },
  { pattern: /\bsrc\/[A-Za-z0-9_./-]+\b/, reason: 'spoon-feeds exact internal src/ file path' },
];

export function lintBriefForSpoilers(title: string, brief: ChallengeBrief): string[] {
  const violations: string[] = [];
  const fields: Array<{ label: string; text: string }> = [
    { label: 'title', text: title },
    { label: 'brief.symptomPreview', text: brief.symptomPreview },
    { label: 'brief.summary', text: brief.summary },
    ...brief.observedSymptoms.map((s, idx) => ({
      label: `brief.observedSymptoms[${idx}]`,
      text: s,
    })),
  ];

  for (const field of fields) {
    for (const rule of BRIEF_SPOILER_PATTERNS) {
      const match = field.text.match(rule.pattern);
      if (match) {
        violations.push(`${field.label} violates R5 spoiler guard (${rule.reason}: "${match[0]}")`);
      }
    }
  }

  for (let i = 0; i < brief.constraints.length; i += 1) {
    const constraint = brief.constraints[i];
    if (/\bcanonical\.patch\b|\brubric\.json\b|\bverification\//i.test(constraint)) {
      violations.push(
        `brief.constraints[${i}] violates R5 spoiler guard (references internal evaluation artifact)`
      );
    }
  }

  return violations;
}

export function extractPatchTargetPaths(patchContent: string): string[] {
  const paths = new Set<string>();
  const lines = patchContent.split(/\r?\n/);

  for (const line of lines) {
    const gitMatch = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (gitMatch) {
      paths.add(gitMatch[1].trim());
      paths.add(gitMatch[2].trim());
      continue;
    }

    const plusMatch = line.match(/^\+\+\+\s+(.+)$/);
    if (plusMatch) {
      const raw = plusMatch[1].trim().split('\t')[0];
      if (raw !== '/dev/null') {
        paths.add(raw.startsWith('b/') ? raw.slice(2) : raw);
      }
      continue;
    }

    const minusMatch = line.match(/^---\s+(.+)$/);
    if (minusMatch) {
      const raw = minusMatch[1].trim().split('\t')[0];
      if (raw !== '/dev/null') {
        paths.add(raw.startsWith('a/') ? raw.slice(2) : raw);
      }
    }
  }

  return Array.from(paths);
}

function matchesBannedPrefix(relPath: string, bannedPaths: readonly string[]): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  for (const rawPrefix of bannedPaths) {
    const prefix = rawPrefix.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!prefix) continue;
    if (prefix.endsWith('/')) {
      const dir = prefix.slice(0, -1);
      if (normalized === dir || normalized.startsWith(prefix)) {
        return true;
      }
    } else if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function hasBannedPath(bannedPaths: readonly string[], target: string): boolean {
  const bare = target.replace(/\/$/, '');
  return bannedPaths.some((entry) => {
    const cleaned = entry.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
    return cleaned === bare;
  });
}

function hasPathTraversal(relPath: string): boolean {
  if (path.isAbsolute(relPath)) return true;
  const parts = relPath.replace(/\\/g, '/').split('/');
  return parts.includes('..');
}

function checkSocraticHintCodeFenceLimit(label: string, text: string): string | null {
  const fenceRegex = /```[^\n]*\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    const codeLines = match[1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (codeLines.length > 2) {
      return `${label} contains a code block with ${codeLines.length} lines (max 2 lines allowed by Spoiler Guard)`;
    }
  }
  return null;
}

export async function extractHiddenTestNames(hiddenTestsDir: string): Promise<string[]> {
  const found = new Set<string>();
  const skipDirs = new Set(['__pycache__', '.pytest_cache', 'node_modules', 'build']);

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        await walk(path.join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(py|cpp|cc|cxx|hpp|h|ts|tsx|js|jsx|go|rs)$/i.test(entry.name)) continue;

      const content = await fs.readFile(path.join(dir, entry.name), 'utf8');

      // Python pytest functions
      for (const m of content.matchAll(/^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/gm)) {
        found.add(m[1]);
      }
      // CodeForge C++ test harness macro CF_TEST(Name)
      for (const m of content.matchAll(/\bCF_TEST\s*\(\s*([A-Za-z0-9_]+)\s*\)/g)) {
        found.add(m[1]);
      }
      // GoogleTest TEST(Suite, Name) / TEST_F(Fixture, Name)
      for (const m of content.matchAll(
        /\bTEST(?:_F|_P)?\s*\(\s*[A-Za-z0-9_]+\s*,\s*([A-Za-z0-9_]+)\s*\)/g
      )) {
        found.add(m[1]);
      }
      // Vitest / Jest it('name', ...) / test('name', ...)
      for (const m of content.matchAll(/\b(?:it|test)\s*\(\s*['"`]([^'"`]+)['"`]/g)) {
        found.add(m[1]);
      }
    }
  }

  await walk(hiddenTestsDir);
  return Array.from(found).sort();
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

function normalizePatchForComparison(patch: string): string {
  return patch
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('index '))
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

export async function validateChallengeRubricAndInvariants(
  challengeDir: string,
  manifest: ChallengeManifestForRubricCheck,
  canonicalPatch: string
): Promise<RubricValidationResult> {
  const errors: string[] = [];
  const slug = manifest.slug;

  // 1. Parse mandatory rubric.json against strict v2.0 schema
  const rubricPath = path.join(challengeDir, 'rubric.json');
  let rawRubric: string;
  try {
    rawRubric = await fs.readFile(rubricPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Challenge '${slug}' is missing mandatory rubric.json (Schema v2.0)`);
    }
    throw err;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawRubric);
  } catch (err) {
    throw new Error(`Challenge '${slug}' has invalid JSON in rubric.json: ${(err as Error).message}`);
  }

  const parsedRubric = ChallengeRubricV2Schema.safeParse(parsedJson);
  if (!parsedRubric.success) {
    const issueSummary = parsedRubric.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    throw new Error(`Challenge '${slug}' rubric.json failed v2.0 schema validation: ${issueSummary}`);
  }
  const rubric = parsedRubric.data;

  // 2. Axis A calibration math & deterministic tier derivation
  const cal = rubric.calibration;
  const computedTotal =
    cal.d1_diagnostic_distance +
    cal.d2_state_complexity +
    cal.d3_constraint_tension +
    cal.d4_solution_openness;

  if (cal.total_difficulty_score !== computedTotal) {
    errors.push(
      `calibration.total_difficulty_score (${cal.total_difficulty_score}) does not equal D1+D2+D3+D4 (${computedTotal})`
    );
  }

  let computedTier: ChallengeDifficulty | null = null;
  try {
    computedTier = deriveChallengeTier(cal);
  } catch (err) {
    errors.push((err as Error).message);
  }

  if (computedTier !== null) {
    if (cal.derived_tier !== computedTier) {
      errors.push(
        `calibration.derived_tier ('${cal.derived_tier}') does not match deterministically derived tier ('${computedTier}')`
      );
    }
    if (manifest.difficulty !== computedTier) {
      errors.push(
        `manifest.difficulty ('${manifest.difficulty}') does not match rubric derived tier ('${computedTier}')`
      );
    }
  }

  const policy = TIER_POLICIES[computedTier ?? manifest.difficulty];

  // 3. HR time calibration bounds & OA cap
  if (manifest.brief.estimatedMinutes !== cal.target_minutes) {
    errors.push(
      `manifest.brief.estimatedMinutes (${manifest.brief.estimatedMinutes}) must equal rubric.calibration.target_minutes (${cal.target_minutes})`
    );
  }
  if (cal.target_minutes > 65) {
    errors.push(`calibration.target_minutes (${cal.target_minutes}) exceeds hard OA cap of 65 minutes`);
  }
  if (
    cal.expert_baseline_minutes < policy.expertMin ||
    cal.expert_baseline_minutes > policy.expertMax
  ) {
    errors.push(
      `calibration.expert_baseline_minutes (${cal.expert_baseline_minutes}) outside ${manifest.difficulty} bounds [${policy.expertMin}, ${policy.expertMax}]`
    );
  }
  if (cal.target_minutes < policy.targetMin || cal.target_minutes > policy.targetMax) {
    errors.push(
      `calibration.target_minutes (${cal.target_minutes}) outside ${manifest.difficulty} bounds [${policy.targetMin}, ${policy.targetMax}]`
    );
  }
  const minTargetFromExpert = Math.round(cal.expert_baseline_minutes * 2.0);
  const maxTargetFromExpert = Math.round(cal.expert_baseline_minutes * 3.8) + 8;
  if (cal.target_minutes < minTargetFromExpert || cal.target_minutes > maxTargetFromExpert) {
    errors.push(
      `calibration.target_minutes (${cal.target_minutes}) out of calibrated range [${minTargetFromExpert}, ${maxTargetFromExpert}] for expert_baseline_minutes=${cal.expert_baseline_minutes}`
    );
  }

  // 4. Tier structural floors (competencies, causal chain, invariants, solution openness, probes)
  const uniqueCompetencies = new Set(rubric.competencies);
  if (uniqueCompetencies.size !== rubric.competencies.length) {
    errors.push('rubric.competencies must not contain duplicate entries');
  }
  if (uniqueCompetencies.size < policy.minCompetencies) {
    errors.push(
      `${manifest.difficulty} requires at least ${policy.minCompetencies} competencies (found ${uniqueCompetencies.size})`
    );
  }
  if (rubric.causal_chain.length < policy.minCausalSteps) {
    errors.push(
      `${manifest.difficulty} requires at least ${policy.minCausalSteps} causal_chain steps (found ${rubric.causal_chain.length})`
    );
  }
  if (rubric.invariants.length < policy.minInvariants) {
    errors.push(
      `${manifest.difficulty} requires at least ${policy.minInvariants} invariants (found ${rubric.invariants.length})`
    );
  }

  const invariantIds = new Set<string>();
  for (const inv of rubric.invariants) {
    if (invariantIds.has(inv.id)) {
      errors.push(`Duplicate invariant id '${inv.id}'`);
    }
    invariantIds.add(inv.id);
  }

  const fullCreditPaths = rubric.valid_solution_paths.filter((p) => p.acceptable_for_full_credit);
  const uniquePathNames = new Set(rubric.valid_solution_paths.map((p) => p.name.toLowerCase()));
  if (uniquePathNames.size !== rubric.valid_solution_paths.length) {
    errors.push('rubric.valid_solution_paths must have unique path names');
  }
  if (fullCreditPaths.length < policy.minFullCreditPaths) {
    errors.push(
      `${manifest.difficulty} requires at least ${policy.minFullCreditPaths} distinct acceptable_for_full_credit valid_solution_paths (found ${fullCreditPaths.length})`
    );
  }
  if (rubric.anti_patterns.length < policy.minAntiPatterns) {
    errors.push(
      `${manifest.difficulty} requires at least ${policy.minAntiPatterns} anti_patterns (found ${rubric.anti_patterns.length})`
    );
  }
  if (rubric.b2b_tradeoff_probes.length < policy.minTradeoffProbes) {
    errors.push(
      `${manifest.difficulty} requires at least ${policy.minTradeoffProbes} b2b_tradeoff_probes (found ${rubric.b2b_tradeoff_probes.length})`
    );
  }

  // 5. Security floor invariants on manifest
  if (!hasBannedPath(manifest.banned_paths, 'hidden_tests')) {
    errors.push("manifest.banned_paths must include 'hidden_tests/'");
  }
  if (!hasBannedPath(manifest.banned_paths, '.git')) {
    errors.push("manifest.banned_paths must include '.git/'");
  }
  if (
    (await fileExists(path.join(challengeDir, 'pyproject.toml'))) &&
    !hasBannedPath(manifest.banned_paths, 'pyproject.toml')
  ) {
    errors.push("manifest.banned_paths must include 'pyproject.toml' when pyproject.toml exists");
  }
  if (
    (await fileExists(path.join(challengeDir, 'CMakeLists.txt'))) &&
    !hasBannedPath(manifest.banned_paths, 'CMakeLists.txt')
  ) {
    errors.push("manifest.banned_paths must include 'CMakeLists.txt' when CMakeLists.txt exists");
  }
  if (manifest.banned_symbols.length === 0) {
    errors.push('manifest.banned_symbols must contain at least one banned process/eval symbol');
  }

  // 6. Key files must exist on disk and be editable non-hidden source files
  const normalizedKeyFiles = new Set<string>();
  for (const keyFile of rubric.key_files) {
    const clean = keyFile.replace(/\\/g, '/').replace(/^\.\//, '');
    normalizedKeyFiles.add(clean);
    if (hasPathTraversal(clean)) {
      errors.push(`rubric.key_files entry '${keyFile}' contains path traversal`);
      continue;
    }
    if (
      matchesBannedPrefix(clean, ['hidden_tests/', 'public_tests/', '.git/', 'verification/'])
    ) {
      errors.push(`rubric.key_files entry '${keyFile}' must reference production source files, not test/internal paths`);
      continue;
    }
    if (!(await fileExists(path.join(challengeDir, clean)))) {
      errors.push(`rubric.key_files entry '${keyFile}' does not exist on disk`);
    }
  }

  // 7. Hidden test traceability (anti-hallucination & R8 deterministic enforcement check)
  const hiddenTestNames = await extractHiddenTestNames(path.join(challengeDir, 'hidden_tests'));
  const hiddenTestSet = new Set(hiddenTestNames);
  if (hiddenTestNames.length === 0) {
    errors.push('hidden_tests/ contains no discoverable test cases');
  }

  for (const inv of rubric.invariants) {
    for (const testName of inv.verified_by_tests) {
      if (!hiddenTestSet.has(testName)) {
        errors.push(
          `Invariant '${inv.id}' references missing hidden test '${testName}' (available: ${hiddenTestNames.join(', ') || 'none'})`
        );
      }
    }
  }

  let deterministicAntiPatterns = 0;
  for (const ap of rubric.anti_patterns) {
    if (ap.enforced_by === 'GATE_1_HIDDEN_TEST') {
      deterministicAntiPatterns += 1;
      if (!hiddenTestSet.has(ap.test_or_rule_ref)) {
        errors.push(
          `Anti-pattern '${ap.pattern}' references missing GATE_1_HIDDEN_TEST '${ap.test_or_rule_ref}'`
        );
      }
    } else if (ap.enforced_by === 'GATE_2_AST') {
      deterministicAntiPatterns += 1;
      const inPaths = hasBannedPath(manifest.banned_paths, ap.test_or_rule_ref);
      const inSymbols = manifest.banned_symbols.includes(ap.test_or_rule_ref);
      if (!inPaths && !inSymbols) {
        errors.push(
          `Anti-pattern '${ap.pattern}' references GATE_2_AST rule '${ap.test_or_rule_ref}' not declared in manifest.banned_paths or manifest.banned_symbols`
        );
      }
    }
  }
  if (deterministicAntiPatterns === 0) {
    errors.push(
      'R8 violation: at least one anti_pattern must be deterministically enforced via GATE_1_HIDDEN_TEST or GATE_2_AST'
    );
  }

  // 8. Canonical patch scope check
  const canonicalPatchPaths = extractPatchTargetPaths(canonicalPatch);
  if (canonicalPatchPaths.length === 0) {
    errors.push('canonical.patch does not declare any target file paths');
  } else {
    let touchesKeyFile = false;
    for (const target of canonicalPatchPaths) {
      const clean = target.replace(/\\/g, '/').replace(/^\.\//, '');
      if (hasPathTraversal(clean)) {
        errors.push(`canonical.patch contains path traversal target '${target}'`);
      }
      if (matchesBannedPrefix(clean, manifest.banned_paths)) {
        errors.push(`canonical.patch modifies banned path '${target}'`);
      }
      if (
        matchesBannedPrefix(clean, [
          'hidden_tests/',
          'public_tests/',
          'verification/',
          'manifest.json',
          'rubric.json',
        ])
      ) {
        errors.push(`canonical.patch must only modify production source files (found '${target}')`);
      }
      if (normalizedKeyFiles.has(clean)) {
        touchesKeyFile = true;
      }
    }
    if (!touchesKeyFile) {
      errors.push('canonical.patch must modify at least one file listed in rubric.key_files');
    }
  }

  // 9. R5 Brief Spoiler Lint + Socratic Hint 2-Line Spoiler Guard
  errors.push(...lintBriefForSpoilers(manifest.title, manifest.brief));

  for (const [label, hint] of [
    ['socratic_hints.tier_1_symptom', rubric.socratic_hints.tier_1_symptom],
    ['socratic_hints.tier_2_localization', rubric.socratic_hints.tier_2_localization],
    ['socratic_hints.tier_3_mechanism', rubric.socratic_hints.tier_3_mechanism],
  ] as const) {
    const fenceErr = checkSocraticHintCodeFenceLimit(label, hint);
    if (fenceErr) errors.push(fenceErr);
  }

  // 10. Category E 4-Patch Verification artifacts (verification/cheat.patch + verification/alternative.patch)
  const verificationDir = path.join(challengeDir, 'verification');
  const cheatPatchPath = path.join(verificationDir, 'cheat.patch');
  let cheatPatch = '';
  if (!(await fileExists(cheatPatchPath))) {
    errors.push(
      'R8 / Category E violation: missing verification/cheat.patch proving anti-gaming rejection'
    );
  } else {
    cheatPatch = await fs.readFile(cheatPatchPath, 'utf8');
    const cheatTargets = extractPatchTargetPaths(cheatPatch);
    if (cheatPatch.trim().length === 0 || cheatTargets.length === 0) {
      errors.push('verification/cheat.patch must be a non-empty valid unified diff');
    } else {
      for (const t of cheatTargets) {
        if (hasPathTraversal(t) || matchesBannedPrefix(t, ['verification/', 'manifest.json', 'rubric.json'])) {
          errors.push(`verification/cheat.patch targets forbidden metadata path '${t}'`);
        }
      }
    }
  }

  const altPatchPath = path.join(verificationDir, 'alternative.patch');
  let alternativePatch: string | null = null;
  const altExists = await fileExists(altPatchPath);
  if (policy.requireAlternativePatch && !altExists) {
    errors.push(
      `R3 / Category E violation: ${manifest.difficulty} challenges require verification/alternative.patch proving solution-space neutrality`
    );
  } else if (altExists) {
    alternativePatch = await fs.readFile(altPatchPath, 'utf8');
    const altTargets = extractPatchTargetPaths(alternativePatch);
    if (alternativePatch.trim().length === 0 || altTargets.length === 0) {
      errors.push('verification/alternative.patch must be a non-empty valid unified diff');
    } else {
      for (const t of altTargets) {
        const clean = t.replace(/\\/g, '/').replace(/^\.\//, '');
        if (hasPathTraversal(clean)) {
          errors.push(`verification/alternative.patch contains path traversal '${t}'`);
        }
        if (matchesBannedPrefix(clean, manifest.banned_paths)) {
          errors.push(`verification/alternative.patch modifies banned path '${t}'`);
        }
        if (
          matchesBannedPrefix(clean, [
            'hidden_tests/',
            'public_tests/',
            'verification/',
            'manifest.json',
            'rubric.json',
          ])
        ) {
          errors.push(
            `verification/alternative.patch must only modify production source files (found '${t}')`
          );
        }
      }
      if (
        normalizePatchForComparison(alternativePatch) ===
        normalizePatchForComparison(canonicalPatch)
      ) {
        errors.push(
          'verification/alternative.patch must implement a genuinely distinct approach from canonical.patch'
        );
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Challenge '${slug}' failed Rubric v2.0 enforcement (${errors.length} violation(s)):\n  - ${errors.join('\n  - ')}`
    );
  }

  return {
    rubric,
    hiddenTestNames,
    canonicalPatchPaths,
    alternativePatch,
    cheatPatch,
  };
}
