import { Prisma, type PrismaClient } from '@prisma/client';
import {
  ExecutionStatus,
  type AstDiffSummary,
  type SessionMode,
  type SessionStatus,
  type SessionSummary,
  type SubmissionRecord,
} from '@codeforge/shared-types';
import { ConflictError } from '../errors/app-error';

export type SessionEntity = Omit<SessionSummary, 'currentPatch'>;

export interface CreateSessionInput {
  userId: string;
  challengeId: string;
  challengeSlug: string;
  mode: SessionMode;
  oaAssessmentId: string | null;
}

export interface CreateSubmissionAndMarkSubmittedInput {
  sessionId: string;
  userId: string;
  submittedAt: Date;
  finalGitDiff: string;
  executionStatus: ExecutionStatus;
  deterministicPass: boolean;
  publicTestsPassed: number;
  hiddenTestsPassed: number;
  peakMemoryKb: number;
  cpuTimeUs: number;
  astDiffSummary: AstDiffSummary;
}

export interface ISessionRepository {
  createSession(input: CreateSessionInput): Promise<SessionEntity>;
  findOwnedById(sessionId: string, userId: string): Promise<SessionEntity | null>;
  submitSessionAtomically(
    input: CreateSubmissionAndMarkSubmittedInput
  ): Promise<SubmissionRecord>;
}

export class PrismaSessionRepository implements ISessionRepository {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async createSession(input: CreateSessionInput): Promise<SessionEntity> {
    const row = await this.prisma.session.create({
      data: {
        userId: input.userId,
        challengeId: input.challengeId,
        mode: input.mode,
        oaAssessmentId: input.oaAssessmentId,
        status: 'ACTIVE',
      },
      include: {
        challenge: {
          select: { slug: true },
        },
      },
    });

    return {
      id: row.id,
      userId: row.userId,
      challengeId: row.challengeId,
      challengeSlug: row.challenge.slug,
      mode: row.mode as SessionMode,
      oaAssessmentId: row.oaAssessmentId,
      status: row.status as SessionStatus,
      lastFlushedSeqId: row.lastFlushedSeqId,
      startedAt: row.startedAt.toISOString(),
      submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    };
  }

  async findOwnedById(sessionId: string, userId: string): Promise<SessionEntity | null> {
    const row = await this.prisma.session.findFirst({
      where: {
        id: sessionId,
        userId,
      },
      include: {
        challenge: {
          select: { slug: true },
        },
      },
    });

    if (!row) return null;

    return {
      id: row.id,
      userId: row.userId,
      challengeId: row.challengeId,
      challengeSlug: row.challenge.slug,
      mode: row.mode as SessionMode,
      oaAssessmentId: row.oaAssessmentId,
      status: row.status as SessionStatus,
      lastFlushedSeqId: row.lastFlushedSeqId,
      startedAt: row.startedAt.toISOString(),
      submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    };
  }

  async submitSessionAtomically(
    input: CreateSubmissionAndMarkSubmittedInput
  ): Promise<SubmissionRecord> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.session.updateMany({
        where: {
          id: input.sessionId,
          userId: input.userId,
          status: 'ACTIVE',
        },
        data: {
          status: 'SUBMITTED',
          submittedAt: input.submittedAt,
        },
      });

      if (updated.count !== 1) {
        throw new ConflictError('Session has already been submitted');
      }

      const created = await tx.submission.create({
        data: {
          sessionId: input.sessionId,
          finalGitDiff: input.finalGitDiff,
          executionStatus: input.executionStatus,
          deterministicPass: input.deterministicPass,
          publicTestsPassed: input.publicTestsPassed,
          hiddenTestsPassed: input.hiddenTestsPassed,
          peakMemoryKb: input.peakMemoryKb,
          cpuTimeUs: BigInt(Math.max(0, Math.floor(input.cpuTimeUs))),
          astDiffSummary: input.astDiffSummary as unknown as Prisma.InputJsonValue,
        },
      });

      return {
        id: created.id,
        sessionId: created.sessionId,
        executionStatus: created.executionStatus as ExecutionStatus,
        deterministicPass: created.deterministicPass,
        publicTestsPassed: created.publicTestsPassed,
        hiddenTestsPassed: created.hiddenTestsPassed,
        peakMemoryKb: created.peakMemoryKb,
        cpuTimeUs: Number(created.cpuTimeUs),
        astDiffSummary: input.astDiffSummary,
        createdAt: created.createdAt.toISOString(),
      };
    });
  }
}
