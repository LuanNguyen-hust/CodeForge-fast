import { Prisma, type PrismaClient } from '@prisma/client';
import type { ChallengeDifficulty, ChallengeSummary } from '@codeforge/shared-types';
import type {
  ChallengeEntity,
  IChallengeRepository,
  UpsertChallengeInput,
} from './challenge-repository';

function mapChallengeSummary(row: {
  id: string;
  slug: string;
  title: string;
  difficulty: string;
  language: string;
  bannedPaths: string[];
  createdAt: Date;
}): ChallengeSummary {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    difficulty: row.difficulty as ChallengeDifficulty,
    language: row.language,
    bannedPaths: row.bannedPaths,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapChallengeEntity(row: {
  id: string;
  slug: string;
  title: string;
  difficulty: string;
  language: string;
  baseRepoS3Uri: string;
  canonicalDiff: string;
  rootCauseRubric: Prisma.JsonValue;
  bannedPaths: string[];
  createdAt: Date;
}): ChallengeEntity {
  const rubric =
    typeof row.rootCauseRubric === 'object' &&
    row.rootCauseRubric !== null &&
    !Array.isArray(row.rootCauseRubric)
      ? (row.rootCauseRubric as Record<string, unknown>)
      : {};

  return {
    ...mapChallengeSummary(row),
    baseRepoS3Uri: row.baseRepoS3Uri,
    canonicalDiff: row.canonicalDiff,
    rootCauseRubric: rubric,
  };
}

export class PrismaChallengeRepository implements IChallengeRepository {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async listChallenges(): Promise<ChallengeSummary[]> {
    const rows = await this.prisma.challenge.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        slug: true,
        title: true,
        difficulty: true,
        language: true,
        bannedPaths: true,
        createdAt: true,
      },
    });
    return rows.map(mapChallengeSummary);
  }

  async findBySlug(slug: string): Promise<ChallengeEntity | null> {
    const row = await this.prisma.challenge.findUnique({ where: { slug } });
    return row ? mapChallengeEntity(row) : null;
  }

  async findById(id: string): Promise<ChallengeEntity | null> {
    const row = await this.prisma.challenge.findUnique({ where: { id } });
    return row ? mapChallengeEntity(row) : null;
  }

  async upsertChallenge(input: UpsertChallengeInput): Promise<ChallengeSummary> {
    const row = await this.prisma.challenge.upsert({
      where: { slug: input.slug },
      create: {
        slug: input.slug,
        title: input.title,
        difficulty: input.difficulty,
        language: input.language,
        baseRepoS3Uri: input.baseRepoS3Uri,
        canonicalDiff: input.canonicalDiff,
        rootCauseRubric: input.rootCauseRubric as Prisma.InputJsonValue,
        bannedPaths: input.bannedPaths,
      },
      update: {
        title: input.title,
        difficulty: input.difficulty,
        language: input.language,
        baseRepoS3Uri: input.baseRepoS3Uri,
        canonicalDiff: input.canonicalDiff,
        rootCauseRubric: input.rootCauseRubric as Prisma.InputJsonValue,
        bannedPaths: input.bannedPaths,
      },
    });
    return mapChallengeSummary(row);
  }
}
