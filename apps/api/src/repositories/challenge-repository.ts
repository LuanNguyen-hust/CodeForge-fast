import type {
  ChallengeBrief,
  ChallengeDifficulty,
  ChallengeSummary,
} from '@codeforge/shared-types';

export interface ChallengeEntity extends ChallengeSummary {
  baseRepoS3Uri: string;
  canonicalDiff: string;
  rootCauseRubric: Record<string, unknown>;
}

export interface UpsertChallengeInput {
  slug: string;
  title: string;
  difficulty: ChallengeDifficulty;
  language: string;
  baseRepoS3Uri: string;
  canonicalDiff: string;
  rootCauseRubric: Record<string, unknown>;
  brief?: ChallengeBrief | null;
  bannedPaths: string[];
}

export interface IChallengeRepository {
  listChallenges(): Promise<ChallengeSummary[]>;
  findBySlug(slug: string): Promise<ChallengeEntity | null>;
  findById(id: string): Promise<ChallengeEntity | null>;
  upsertChallenge(input: UpsertChallengeInput): Promise<ChallengeSummary>;
}
