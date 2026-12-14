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

    const now = new Date();
    const timeLimitSec =
      params.mode === 'B2B_OA' ? (challenge.brief?.estimatedMinutes ?? 45) * 60 : null;
    const expiresAt =
      timeLimitSec !== null ? new Date(now.getTime() + timeLimitSec * 1000) : null;

    const session = await this.sessionRepo.createSession({
      userId: params.userId,
      challengeId: challenge.id,
      challengeSlug: challenge.slug,
      mode: params.mode,
      oaAssessmentId: params.oaAssessmentId ?? null,
      timeLimitSec,
      expiresAt,
    });

    await this.patchStore.initPatch(session.id);

    return {
      ...session,
      expiresAt: session.expiresAt ?? (expiresAt ? expiresAt.toISOString() : null),
      serverNow: now.toISOString(),
      currentPatch: '',
      latestSubmission: null,
    };
  }

  async getSession(sessionId: string, userId: string): Promise<SessionSummary> {
    const session = await this.sessionRepo.findOwnedById(sessionId, userId);
    if (!session) {
      throw new NotFoundError('Session not found');
    }
    const latestDetail =
      session.status !== 'ACTIVE' && this.sessionRepo.findLatestSubmissionDetail
        ? await this.sessionRepo.findLatestSubmissionDetail(session.id)
        : null;
    const redisPatch = await this.patchStore.getPatch(session.id);
    const currentPatch =
      session.status !== 'ACTIVE' && latestDetail
        ? latestDetail.finalGitDiff
        : (redisPatch ?? '');
    return {
      ...session,
      serverNow: new Date().toISOString(),
      currentPatch,
      latestSubmission: latestDetail?.submission ?? null,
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
    if (session.expiresAt && Date.now() > Date.parse(session.expiresAt)) {
      throw new ConflictError('Assessment time limit has expired', 'SESSION_EXPIRED');
    }

    const { bytes } = await this.patchStore.savePatch(session.id, gitPatch);
    return { saved: true, bytes };
  }
}
