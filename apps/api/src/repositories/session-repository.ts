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
  timeLimitSec?: number | null;
  expiresAt?: Date | null;
}

export interface SubmissionDetailRecord {
  submission: SubmissionRecord;
  finalGitDiff: string;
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
  findLatestSubmissionDetail?(sessionId: string): Promise<SubmissionDetailRecord | null>;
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
        timeLimitSec: input.timeLimitSec ?? null,
        expiresAt: input.expiresAt ?? null,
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
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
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
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    };
  }

  async findLatestSubmissionDetail(sessionId: string): Promise<SubmissionDetailRecord | null> {
    const row = await this.prisma.submission.findFirst({
      where: { sessionId },
      orderBy: { createdAt: 'desc' },
    });
    if (!row) return null;
    const astDiffSummary =
      typeof row.astDiffSummary === 'object' &&
      row.astDiffSummary !== null &&
      !Array.isArray(row.astDiffSummary)
        ? (row.astDiffSummary as unknown as AstDiffSummary)
        : {
            modifiedFunctions: [],
            modifiedClasses: [],
            complexityDelta: 0,
            bannedViolations: [],
            sanitizedDiff: '',
          };
    return {
      finalGitDiff: row.finalGitDiff,
      submission: {
        id: row.id,
        sessionId: row.sessionId,
        executionStatus: row.executionStatus as ExecutionStatus,
        deterministicPass: row.deterministicPass,
        publicTestsPassed: row.publicTestsPassed,
        hiddenTestsPassed: row.hiddenTestsPassed,
        peakMemoryKb: row.peakMemoryKb,
        cpuTimeUs: Number(row.cpuTimeUs),
        astDiffSummary,
        createdAt: row.createdAt.toISOString(),
      },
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
