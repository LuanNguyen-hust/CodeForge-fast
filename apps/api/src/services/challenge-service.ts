import type { ChallengeDetail, ChallengeSummary } from '@codeforge/shared-types';
import { NotFoundError, ValidationError } from '../errors/app-error';
import type { IChallengeRepository } from '../repositories/challenge-repository';
import type { IChallengeFileProvider } from './challenge-file-provider';

const SAFE_SLUG_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export class ChallengeService {
  private readonly challengeRepo: IChallengeRepository;
  private readonly fileProvider: IChallengeFileProvider;

  constructor(challengeRepo: IChallengeRepository, fileProvider: IChallengeFileProvider) {
    this.challengeRepo = challengeRepo;
    this.fileProvider = fileProvider;
  }

  async listChallenges(): Promise<ChallengeSummary[]> {
    return this.challengeRepo.listChallenges();
  }

  async getChallengeBySlug(slug: string): Promise<ChallengeDetail> {
    if (!SAFE_SLUG_REGEX.test(slug)) {
      throw new ValidationError('Invalid challenge slug');
    }
    const challenge = await this.challengeRepo.findBySlug(slug);
    if (!challenge) {
      throw new NotFoundError(`Challenge '${slug}' not found`);
    }

    const files = await this.fileProvider.loadFiles(challenge.slug, challenge.bannedPaths);
    return {
      id: challenge.id,
      slug: challenge.slug,
      title: challenge.title,
      difficulty: challenge.difficulty,
      language: challenge.language,
      bannedPaths: challenge.bannedPaths,
      ...(challenge.brief ? { brief: challenge.brief } : {}),
      createdAt: challenge.createdAt,
      files,
    };
  }
}
