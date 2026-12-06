import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { UpsertChallengeInput } from '../repositories/challenge-repository';

const ManifestSchema = z.object({
  slug: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  title: z.string().min(1),
  language: z.string().min(1),
  difficulty: z.enum(['MEDIUM', 'HARD', 'STAFF']),
  banned_paths: z.array(z.string()).default([]),
});

export interface ChallengeSeederTarget {
  upsertChallenge(input: UpsertChallengeInput): Promise<unknown>;
}

async function readOptionalJson(filePath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw err;
  }
}

export async function discoverChallengesFromDisk(
  challengesRoot: string
): Promise<UpsertChallengeInput[]> {
  const absRoot = path.resolve(challengesRoot);
  const entries = await fs.readdir(absRoot, { withFileTypes: true });
  const results: UpsertChallengeInput[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const challengeDir = path.join(absRoot, entry.name);
    const manifestPath = path.join(challengeDir, 'manifest.json');

    let rawManifest: string;
    try {
      rawManifest = await fs.readFile(manifestPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }
      throw err;
    }

    const parsedManifest = ManifestSchema.parse(JSON.parse(rawManifest));
    const canonicalDiff = await fs.readFile(path.join(challengeDir, 'canonical.patch'), 'utf8');
    const rootCauseRubric = await readOptionalJson(path.join(challengeDir, 'rubric.json'));

    results.push({
      slug: parsedManifest.slug,
      title: parsedManifest.title,
      difficulty: parsedManifest.difficulty,
      language: parsedManifest.language,
      baseRepoS3Uri: `local://challenges/${parsedManifest.slug}`,
      canonicalDiff,
      rootCauseRubric,
      bannedPaths: parsedManifest.banned_paths,
    });
  }

  results.sort((a, b) => a.slug.localeCompare(b.slug));
  return results;
}

export async function seedChallenges(
  repo: ChallengeSeederTarget,
  challengesRoot: string
): Promise<number> {
  const discovered = await discoverChallengesFromDisk(challengesRoot);
  for (const challenge of discovered) {
    await repo.upsertChallenge(challenge);
  }
  return discovered.length;
}

async function runCli(): Promise<void> {
  const dotenv = await import('dotenv');
  dotenv.config();
  const { PrismaClient } = await import('@prisma/client');
  const { PrismaChallengeRepository } = await import('../repositories/prisma-challenge-repository');
  const challengesRoot =
    process.env.CHALLENGES_ROOT ?? path.resolve(__dirname, '../../../../challenges');
  const prisma = new PrismaClient();
  try {
    const repo = new PrismaChallengeRepository(prisma);
    const count = await seedChallenges(repo, challengesRoot);
    console.log(`Seeded ${count} challenge(s) from ${path.resolve(challengesRoot)}`);
  } finally {
    await prisma.$disconnect();
  }
}

if (typeof require !== 'undefined' && require.main === module) {
  runCli().catch((err) => {
    console.error('Failed to seed challenges:', err);
    process.exitCode = 1;
  });
}
