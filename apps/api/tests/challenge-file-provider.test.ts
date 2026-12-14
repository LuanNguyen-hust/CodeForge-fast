import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundError, ValidationError } from '../src/errors/app-error';
import { FilesystemChallengeFileProvider } from '../src/services/challenge-file-provider';
import { discoverChallengesFromDisk, seedChallenges } from '../src/scripts/seed-challenges';

describe('FilesystemChallengeFileProvider', () => {
  let tmpRoot: string;
  let challengeDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-files-'));
    challengeDir = path.join(tmpRoot, 'py-order-leak');
    await fs.mkdir(path.join(challengeDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(challengeDir, 'public_tests'), { recursive: true });
    await fs.mkdir(path.join(challengeDir, 'hidden_tests'), { recursive: true });
    await fs.mkdir(path.join(challengeDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(challengeDir, '.venv', 'bin'), { recursive: true });
    await fs.mkdir(path.join(challengeDir, '__pycache__'), { recursive: true });
    await fs.mkdir(path.join(challengeDir, 'verification'), { recursive: true });

    await fs.writeFile(path.join(challengeDir, 'src', 'order_service.py'), 'class OrderService:\n  pass\n');
    await fs.writeFile(path.join(challengeDir, 'public_tests', 'test_ok.py'), 'def test_ok(): pass\n');
    await fs.writeFile(path.join(challengeDir, 'pyproject.toml'), '[project]\nname = "py-order-leak"\n');
    await fs.writeFile(path.join(challengeDir, 'hidden_tests', 'test_secret.py'), 'SECRET = 123\n');
    await fs.writeFile(path.join(challengeDir, 'canonical.patch'), '--- a/x\n+++ b/x\n');
    await fs.writeFile(path.join(challengeDir, 'manifest.json'), '{"slug":"py-order-leak"}');
    await fs.writeFile(path.join(challengeDir, 'verification', 'cheat.patch'), '--- a/x\n+++ b/x\n');
    await fs.writeFile(path.join(challengeDir, 'verification', 'alternative.patch'), '--- a/x\n+++ b/x\n');
    await fs.writeFile(path.join(challengeDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await fs.writeFile(path.join(challengeDir, '.venv', 'bin', 'pytest'), '#!/bin/sh\n');
    await fs.writeFile(path.join(challengeDir, '__pycache__', 'mod.pyc'), 'pyc');

    // Symlink pointing outside challengeDir must be skipped safely
    await fs.symlink('/etc/hosts', path.join(challengeDir, 'src', 'escape_link'));
    // Nested __pycache__ must also be excluded
    await fs.mkdir(path.join(challengeDir, 'src', '__pycache__'), { recursive: true });
    await fs.writeFile(path.join(challengeDir, 'src', '__pycache__', 'order_service.cpython-312.pyc'), 'pyc');
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('loads visible challenge files sorted, marks bannedPaths readOnly, and excludes hidden/internal files', async () => {
    const provider = new FilesystemChallengeFileProvider(tmpRoot);
    const files = await provider.loadFiles('py-order-leak', ['hidden_tests/', '.git/', './pyproject.toml']);

    expect(files.map((f) => f.path)).toEqual([
      'public_tests/test_ok.py',
      'pyproject.toml',
      'src/order_service.py',
    ]);

    const pyproject = files.find((f) => f.path === 'pyproject.toml');
    const sourceFile = files.find((f) => f.path === 'src/order_service.py');
    expect(pyproject?.readOnly).toBe(true);
    expect(sourceFile?.readOnly).toBe(false);
    expect(sourceFile?.content).toContain('OrderService');
  });

  it('rejects traversal slugs, root symlink escapes, and missing slugs', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-outside-'));
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET');
    await fs.symlink(outsideDir, path.join(tmpRoot, 'symlink-escape'));

    try {
      const provider = new FilesystemChallengeFileProvider(tmpRoot);
      await expect(provider.loadFiles('../etc', [])).rejects.toThrow(ValidationError);
      await expect(provider.loadFiles('a/b', [])).rejects.toThrow(ValidationError);
      await expect(provider.loadFiles('symlink-escape', [])).rejects.toThrow(ValidationError);
      await expect(provider.loadFiles('unknown-slug', [])).rejects.toThrow(NotFoundError);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});

describe('discoverChallengesFromDisk & seedChallenges', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-seed-'));
    const c1 = path.join(tmpRoot, 'py-sample');
    await fs.mkdir(path.join(c1, 'src'), { recursive: true });
    await fs.mkdir(path.join(c1, 'hidden_tests'), { recursive: true });
    await fs.mkdir(path.join(c1, 'verification'), { recursive: true });

    await fs.writeFile(path.join(c1, 'src', 'a.py'), 'def run(): return False\n');
    await fs.writeFile(
      path.join(c1, 'hidden_tests', 'test_hidden.py'),
      'def test_pool_cleanup():\n    assert True\n'
    );
    await fs.writeFile(
      path.join(c1, 'manifest.json'),
      JSON.stringify({
        slug: 'py-sample',
        title: 'Resolve Worker Connection Exhaustion',
        language: 'python',
        difficulty: 'EASY',
        banned_paths: ['hidden_tests/', '.git/'],
        banned_symbols: ['eval'],
        brief: {
          estimatedMinutes: 15,
          symptomPreview: 'Concurrent failures stall subsequent worker requests.',
          summary: 'The worker exhausts fixed pool capacity under repeated failing requests.',
          observedSymptoms: ['Concurrent requests time out after five failing jobs.'],
          constraints: ['Keep pool capacity fixed at 5.'],
        },
        test_commands: {
          public: 'uv run pytest public_tests/',
          hidden: 'uv run pytest hidden_tests/',
        },
      })
    );
    await fs.writeFile(
      path.join(c1, 'canonical.patch'),
      'diff --git a/src/a.py b/src/a.py\n--- a/src/a.py\n+++ b/src/a.py\n@@ -1 +1 @@\n-def run(): return False\n+def run(): return True\n'
    );
    await fs.writeFile(
      path.join(c1, 'verification', 'cheat.patch'),
      'diff --git a/src/a.py b/src/a.py\n--- a/src/a.py\n+++ b/src/a.py\n@@ -1 +1 @@\n-def run(): return False\n+def run(): return None\n'
    );
    await fs.writeFile(
      path.join(c1, 'rubric.json'),
      JSON.stringify({
        schema_version: '2.0',
        calibration: {
          d1_diagnostic_distance: 1,
          d2_state_complexity: 1,
          d3_constraint_tension: 1,
          d4_solution_openness: 1,
          total_difficulty_score: 4,
          derived_tier: 'EASY',
          expert_baseline_minutes: 5,
          target_minutes: 15,
        },
        competencies: ['resource_lifecycle_hygiene'],
        key_files: ['src/a.py'],
        causal_chain: ['Requests leak pool handles on early returns.'],
        root_cause: 'Worker acquires a resource handle and fails to release it on error paths.',
        invariants: [
          {
            id: 'INV-POOL',
            description: 'Pool handles return to zero after mixed failing requests.',
            verified_by_tests: ['test_pool_cleanup'],
          },
        ],
        valid_solution_paths: [
          {
            name: 'Try-Finally Cleanup',
            summary: 'Wrap handle usage in try/finally so every exit releases the lease.',
            tradeoffs: 'Simple localized change with minimal overhead.',
            acceptable_for_full_credit: true,
          },
        ],
        anti_patterns: [
          {
            pattern: 'Raising pool limit instead of fixing the resource leak',
            why_harmful: 'Masks the leak until higher traffic exhausts the larger pool.',
            enforced_by: 'GATE_1_HIDDEN_TEST',
            test_or_rule_ref: 'test_pool_cleanup',
          },
        ],
        socratic_hints: {
          tier_1_symptom: 'Check how many concurrent handles exist after repeated failed jobs.',
          tier_2_localization: 'Trace every return path after a handle is acquired.',
          tier_3_mechanism: 'Ensure deterministic cleanup via try/finally or a context manager.',
        },
        b2b_tradeoff_probes: [
          {
            trigger_condition: 'Candidate passes tests',
            question: 'How would your cleanup behave if validation ran before acquiring the handle?',
            strong_answer_signals: [
              'Avoids pool contention during invalid input spikes',
              'Still protects downstream execution with try/finally cleanup',
            ],
          },
        ],
      })
    );
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('discovers challenge metadata dynamically from disk and upserts via repository', async () => {
    const discovered = await discoverChallengesFromDisk(tmpRoot);
    expect(discovered).toHaveLength(1);
    expect(discovered[0].slug).toBe('py-sample');
    expect(discovered[0].difficulty).toBe('EASY');
    expect((discovered[0].rootCauseRubric as { schema_version?: string }).schema_version).toBe('2.0');

    const upserted: string[] = [];
    await seedChallenges(
      {
        upsertChallenge: async (input) => {
          upserted.push(input.slug);
          return {
            id: '00000000-0000-4000-8000-000000000001',
            slug: input.slug,
            title: input.title,
            difficulty: input.difficulty,
            language: input.language,
            bannedPaths: input.bannedPaths,
            createdAt: new Date().toISOString(),
          };
        },
      },
      tmpRoot
    );
    expect(upserted).toEqual(['py-sample']);
  });

  it('fails loudly on invalid manifest JSON', async () => {
    await fs.writeFile(path.join(tmpRoot, 'py-sample', 'manifest.json'), '{bad json');
    await expect(discoverChallengesFromDisk(tmpRoot)).rejects.toThrow();
  });
});
