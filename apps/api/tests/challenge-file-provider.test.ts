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

    await fs.writeFile(path.join(challengeDir, 'src', 'order_service.py'), 'class OrderService:\n  pass\n');
    await fs.writeFile(path.join(challengeDir, 'public_tests', 'test_ok.py'), 'def test_ok(): pass\n');
    await fs.writeFile(path.join(challengeDir, 'pyproject.toml'), '[project]\nname = "py-order-leak"\n');
    await fs.writeFile(path.join(challengeDir, 'hidden_tests', 'test_secret.py'), 'SECRET = 123\n');
    await fs.writeFile(path.join(challengeDir, 'canonical.patch'), '--- a/x\n+++ b/x\n');
    await fs.writeFile(path.join(challengeDir, 'manifest.json'), '{"slug":"py-order-leak"}');
    await fs.writeFile(path.join(challengeDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await fs.writeFile(path.join(challengeDir, '.venv', 'bin', 'pytest'), '#!/bin/sh\n');
    await fs.writeFile(path.join(challengeDir, '__pycache__', 'mod.pyc'), 'pyc');

    // Symlink pointing outside challengeDir must be skipped safely
    await fs.symlink('/etc/hosts', path.join(challengeDir, 'src', 'escape_link'));
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('loads visible challenge files sorted, marks bannedPaths readOnly, and excludes hidden/internal files', async () => {
    const provider = new FilesystemChallengeFileProvider(tmpRoot);
    const files = await provider.loadFiles('py-order-leak', ['hidden_tests/', '.git/', 'pyproject.toml']);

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

  it('rejects traversal slugs with ValidationError and missing slugs with NotFoundError', async () => {
    const provider = new FilesystemChallengeFileProvider(tmpRoot);
    await expect(provider.loadFiles('../etc', [])).rejects.toThrow(ValidationError);
    await expect(provider.loadFiles('a/b', [])).rejects.toThrow(ValidationError);
    await expect(provider.loadFiles('unknown-slug', [])).rejects.toThrow(NotFoundError);
  });
});

describe('discoverChallengesFromDisk & seedChallenges', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-seed-'));
    const c1 = path.join(tmpRoot, 'py-sample');
    await fs.mkdir(c1, { recursive: true });
    await fs.writeFile(
      path.join(c1, 'manifest.json'),
      JSON.stringify({
        slug: 'py-sample',
        title: 'Sample Bug',
        language: 'python',
        difficulty: 'HARD',
        banned_paths: ['hidden_tests/', '.git/'],
      })
    );
    await fs.writeFile(path.join(c1, 'canonical.patch'), '--- a/src/a.py\n+++ b/src/a.py\n');
    await fs.writeFile(
      path.join(c1, 'rubric.json'),
      JSON.stringify({ root_cause: 'Missing finally cleanup' })
    );
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('discovers challenge metadata dynamically from disk and upserts via repository', async () => {
    const discovered = await discoverChallengesFromDisk(tmpRoot);
    expect(discovered).toHaveLength(1);
    expect(discovered[0].slug).toBe('py-sample');
    expect(discovered[0].difficulty).toBe('HARD');
    expect(discovered[0].rootCauseRubric).toEqual({ root_cause: 'Missing finally cleanup' });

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
