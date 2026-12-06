import type { SessionMode, SessionSummary } from '@codeforge/shared-types';
import { ConflictError, NotFoundError } from '../errors/app-error';
import type { IChallengeRepository } from '../repositories/challenge-repository';
import type { ISessionRepository } from '../repositories/session-repository';
import type { IPatchStore } from '../stores/patch-store';

export interface CreateSessionParams {
  userId: string;
  challengeSlug: string;
  mode: SessionMode;
  oaAssessmentId?: string | null;
}

export class SessionService {
  private readonly challengeRepo: IChallengeRepository;
  private readonly sessionRepo: ISessionRepository;
  private readonly patchStore: IPatchStore;

  constructor(
    challengeRepo: IChallengeRepository,
    sessionRepo: ISessionRepository,
    patchStore: IPatchStore
  ) {
    this.challengeRepo = challengeRepo;
    this.sessionRepo = sessionRepo;
    this.patchStore = patchStore;
  }

  async createSession(params: CreateSessionParams): Promise<SessionSummary> {
    const challenge = await this.challengeRepo.findBySlug(params.challengeSlug);
    if (!challenge) {
      throw new NotFoundError(`Challenge '${params.challengeSlug}' not found`);
    }

    const session = await this.sessionRepo.createSession({
      userId: params.userId,
      challengeId: challenge.id,
      challengeSlug: challenge.slug,
      mode: params.mode,
      oaAssessmentId: params.oaAssessmentId ?? null,
    });

    await this.patchStore.initPatch(session.id);

    return {
      ...session,
      currentPatch: '',
    };
  }

  async getSession(sessionId: string, userId: string): Promise<SessionSummary> {
    const session = await this.sessionRepo.findOwnedById(sessionId, userId);
    if (!session) {
      throw new NotFoundError('Session not found');
    }
    const currentPatch = (await this.patchStore.getPatch(session.id)) ?? '';
    return {
      ...session,
      currentPatch,
    };
  }

  async syncPatch(
    sessionId: string,
    userId: string,
    gitPatch: string
  ): Promise<{ saved: true; bytes: number }> {
    const session = await this.sessionRepo.findOwnedById(sessionId, userId);
    if (!session) {
      throw new NotFoundError('Session not found');
    }
    if (session.status !== 'ACTIVE') {
      throw new ConflictError('Cannot modify patch after session submission');
    }

    const { bytes } = await this.patchStore.savePatch(session.id, gitPatch);
    return { saved: true, bytes };
  }
}
