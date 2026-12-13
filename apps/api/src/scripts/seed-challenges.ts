import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ChallengeBrief } from '@codeforge/shared-types';
import type { UpsertChallengeInput } from '../repositories/challenge-repository';
import { validateChallengeRubricAndInvariants } from '../validation/challenge-rubric';

function validateSafeCommandString(cmd: string): string | null {
  let inToken = false;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;
  let tokenCount = 0;

  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];

    if (escaped) {
      escaped = false;
      inToken = true;
      continue;
    }

    if (inSingleQuote) {
      if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (
      ch === ';' ||
      ch === '|' ||
      ch === '&' ||
      ch === '`' ||
      ch === '<' ||
      ch === '>'
    ) {
      return `Shell metacharacter '${ch}' is forbidden in manifest commands`;
    }

    if (ch === '$' && i + 1 < cmd.length && cmd[i + 1] === '(') {
      return "Command substitution '$(' is forbidden in manifest commands";
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokenCount += 1;
        inToken = false;
      }
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      inToken = true;
    } else if (ch === "'") {
      inSingleQuote = true;
      inToken = true;
    } else if (ch === '"') {
      inDoubleQuote = true;
      inToken = true;
    } else {
      inToken = true;
    }
  }

  if (escaped || inSingleQuote || inDoubleQuote) {
    return 'Unclosed quote or trailing escape in manifest command';
  }

  if (inToken) {
    tokenCount += 1;
  }

  if (tokenCount === 0) {
    return 'Manifest command must not be empty';
  }

  return null;
}

const SafeCommandSchema = z
  .union([
    z.string().min(1),
    z.array(z.string().min(1)).min(1),
  ])
  .superRefine((value, ctx) => {
    if (typeof value === 'string') {
      const err = validateSafeCommandString(value);
      if (err) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
      }
    }
  });

export const ChallengeBriefSchema: z.ZodType<ChallengeBrief> = z.object({
  summary: z.string().trim().min(1, 'brief.summary is required'),
  symptomPreview: z.string().trim().min(1, 'brief.symptomPreview is required'),
  observedSymptoms: z
    .array(z.string().trim().min(1))
    .min(1, 'brief.observedSymptoms must contain at least one item'),
  constraints: z
    .array(z.string().trim().min(1))
    .min(1, 'brief.constraints must contain at least one item'),
  estimatedMinutes: z.number().int().min(1).max(240),
});

const ManifestSchema = z
  .object({
    slug: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    title: z.string().trim().min(1),
    language: z.string().trim().min(1),
    difficulty: z.enum(['EASY', 'MEDIUM', 'HARD', 'STAFF']),
    test_runner: z.string().trim().min(1).optional(),
    banned_paths: z.array(z.string().trim().min(1)).default([]),
    banned_symbols: z.array(z.string().trim().min(1)).default([]),
    brief: ChallengeBriefSchema,
    build_command: SafeCommandSchema.optional(),
    build_commands: z.array(SafeCommandSchema).optional(),
    test_commands: z.object({
      public: SafeCommandSchema,
      hidden: SafeCommandSchema,
    }),
  })
  .superRefine((manifest, ctx) => {
    if (manifest.build_command !== undefined && manifest.build_commands !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['build_commands'],
        message: 'Manifest cannot specify both build_command and build_commands',
      });
    }
  });

export interface ChallengeSeederTarget {
  upsertChallenge(input: UpsertChallengeInput): Promise<unknown>;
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
    if (parsedManifest.slug !== entry.name) {
      throw new Error(
        `Challenge manifest slug '${parsedManifest.slug}' does not match directory name '${entry.name}'`
      );
    }

    const canonicalPatchPath = path.join(challengeDir, 'canonical.patch');
    const canonicalDiff = await fs.readFile(canonicalPatchPath, 'utf8');
    if (canonicalDiff.trim().length === 0) {
      throw new Error(`Challenge '${parsedManifest.slug}' has an empty canonical.patch`);
    }

    const validated = await validateChallengeRubricAndInvariants(
      challengeDir,
      {
        slug: parsedManifest.slug,
        title: parsedManifest.title,
        language: parsedManifest.language,
        difficulty: parsedManifest.difficulty,
        banned_paths: parsedManifest.banned_paths,
        banned_symbols: parsedManifest.banned_symbols,
        brief: parsedManifest.brief,
      },
      canonicalDiff
    );

    results.push({
      slug: parsedManifest.slug,
      title: parsedManifest.title,
      difficulty: parsedManifest.difficulty,
      language: parsedManifest.language,
      baseRepoS3Uri: `local://challenges/${parsedManifest.slug}`,
      canonicalDiff,
      rootCauseRubric: validated.rubric as unknown as Record<string, unknown>,
      brief: parsedManifest.brief,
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
