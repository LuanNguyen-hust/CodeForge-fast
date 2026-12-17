import {
  ExecutionStatus,
  getTelemetryPolicy,
  type AstDiffSummary,
  type ExecutionMode,
  type ExecutionResponse,
  type SubmissionBarrierPayload,
  type SubmitSolutionResponse,
  type TelemetryBarrierStatus,
  type TestExecutionTelemetryPayload,
} from '@codeforge/shared-types';
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../errors/app-error';
import type { IChallengeRepository } from '../repositories/challenge-repository';
import type { ICheckpointRepository } from '../repositories/checkpoint-repository';
import type { ISessionRepository, SessionEntity } from '../repositories/session-repository';
import type { IPatchStore } from '../stores/patch-store';
import { computePatchDiffHash } from './checkpoint-service';
import type { TelemetryService } from './telemetry-service';
import type { TelemetryFlusher } from './telemetry_flusher';
import type { WorkerPoolService } from './worker-pool';

const EMPTY_AST_SUMMARY: AstDiffSummary = {
  modifiedFunctions: [],
  modifiedClasses: [],
  complexityDelta: 0,
  locDelta: 0,
  bannedViolations: [],
  sanitizedDiff: '',
};

const SUBMIT_EXPIRY_GRACE_MS = 10_000;

function buildTestExecutionPayload(
  mode: ExecutionMode,
  execution: ExecutionResponse,
  durationMs: number,
  diffHash?: string
): Record<string, unknown> {
  const payload: TestExecutionTelemetryPayload = {
    mode,
    status: execution.status,
    exitCode: execution.exitCode,
    passedCount: execution.passedCount,
    failedCount: execution.failedCount,
    ...(execution.publicPassedCount !== undefined
      ? { publicPassedCount: execution.publicPassedCount }
      : {}),
    ...(execution.hiddenPassedCount !== undefined
      ? { hiddenPassedCount: execution.hiddenPassedCount }
      : {}),
    peakMemoryKb: execution.peakMemoryKb,
    cpuTimeUs: execution.cpuTimeUs,
    durationMs,
    ...(diffHash !== undefined ? { diffHash } : {}),
    ...(execution.astSummary
      ? {
          modifiedFunctions: execution.astSummary.modifiedFunctions,
          complexityDelta: execution.astSummary.complexityDelta,
          bannedViolations: execution.astSummary.bannedViolations,
        }
      : {}),
  };
  return payload as unknown as Record<string, unknown>;
}

export class ExecutionService {
  private readonly sessionRepo: ISessionRepository;
  private readonly challengeRepo: IChallengeRepository;
  private readonly patchStore: IPatchStore;
  private readonly workerPool: WorkerPoolService;
  private readonly telemetryService?: TelemetryService;
  private readonly telemetryFlusher?: TelemetryFlusher;
  private readonly checkpointRepo?: ICheckpointRepository;
  private readonly inFlightSessions = new Set<string>();

  constructor(
    sessionRepo: ISessionRepository,
    challengeRepo: IChallengeRepository,
    patchStore: IPatchStore,
    workerPool: WorkerPoolService,
    telemetryService?: TelemetryService,
    telemetryFlusher?: TelemetryFlusher,
    checkpointRepo?: ICheckpointRepository
  ) {
    this.sessionRepo = sessionRepo;
    this.challengeRepo = challengeRepo;
    this.patchStore = patchStore;
    this.workerPool = workerPool;
    this.telemetryService = telemetryService;
    this.telemetryFlusher = telemetryFlusher;
    this.checkpointRepo = checkpointRepo;
  }

  async runPublic(
    sessionId: string,
    userId: string,
    inlinePatch?: string
  ): Promise<ExecutionResponse> {
    const startMs = Date.now();
    const { gitPatch, execution } = await this.prepareAndExecute(
      sessionId,
      userId,
      'PUBLIC_RUN',
      inlinePatch
    );
    const durationMs = Date.now() - startMs;

    if (this.telemetryService) {
      await this.telemetryService.recordServerEvent(
        sessionId,
        'TEST_EXECUTION',
        buildTestExecutionPayload('PUBLIC_RUN', execution, durationMs, computePatchDiffHash(gitPatch))
      );
    }

    return execution;
  }

  async submitSolution(
    sessionId: string,
    userId: string,
    inlinePatch?: string,
    expectedLastSeqId?: number,
    checkpointId?: string
  ): Promise<SubmitSolutionResponse> {
    if (checkpointId !== undefined && inlinePatch !== undefined) {
      throw new ValidationError('Cannot specify both gitPatch and checkpointId when submitting');
    }

    const startMs = Date.now();
    let backgroundFlushKick: Promise<unknown> | null = null;

    const { session, gitPatch, execution } = await this.prepareAndExecute(
      sessionId,
      userId,
      'HIDDEN_SUBMIT',
      inlinePatch,
      () => {
        if (expectedLastSeqId && expectedLastSeqId > 0 && this.telemetryFlusher) {
          backgroundFlushKick = this.telemetryFlusher
            .flushOnce({ blockMs: 0 })
            .catch(() => undefined);
        }
      },
      checkpointId
    );
    const durationMs = Date.now() - startMs;

    if (execution.status === ExecutionStatus.SERVER_FAILURE) {
      throw new ServiceUnavailableError(
        'Execution worker encountered an internal failure; please retry your submission'
      );
    }

    const submission = await this.sessionRepo.submitSessionAtomically({
      sessionId,
      userId,
      submittedAt: new Date(),
      finalGitDiff: gitPatch,
      executionStatus: execution.status,
      deterministicPass: execution.status === ExecutionStatus.PASSED,
      publicTestsPassed: execution.publicPassedCount ?? 0,
      hiddenTestsPassed: execution.hiddenPassedCount ?? 0,
      peakMemoryKb: Math.min(2_147_483_647, Math.max(0, Math.floor(execution.peakMemoryKb))),
      cpuTimeUs: execution.cpuTimeUs,
      astDiffSummary: execution.astSummary ?? EMPTY_AST_SUMMARY,
    });

    if (checkpointId !== undefined) {
      // Sync promoted checkpoint patch only after submission commits (zero draft clobber on retryable 503).
      await this.patchStore.savePatch(sessionId, gitPatch).catch(() => undefined);
    }

    if (backgroundFlushKick) {
      await backgroundFlushKick;
    }

    let telemetryBarrier: TelemetryBarrierStatus | undefined;
    if (this.telemetryFlusher) {
      const policy = getTelemetryPolicy(session.mode);
      telemetryBarrier = await this.telemetryFlusher.waitForSequenceBarrier(
        sessionId,
        expectedLastSeqId ?? 0,
        policy.submissionBarrierTimeoutMs
      );
    }

    if (this.telemetryService) {
      await this.telemetryService.recordServerEvent(
        sessionId,
        'TEST_EXECUTION',
        buildTestExecutionPayload(
          'HIDDEN_SUBMIT',
          execution,
          durationMs,
          computePatchDiffHash(gitPatch)
        )
      );

      if (telemetryBarrier) {
        const barrierPayload: SubmissionBarrierPayload = {
          expectedClientSeqId: telemetryBarrier.expectedClientSeqId,
          flushedClientSeqId: telemetryBarrier.flushedClientSeqId,
          barrierSatisfied: telemetryBarrier.satisfied,
          waitMs: telemetryBarrier.waitMs,
          mode: session.mode,
          telemetryIncomplete: telemetryBarrier.telemetryIncomplete,
        };
        await this.telemetryService.recordServerEvent(
          sessionId,
          'SUBMISSION_BARRIER',
          barrierPayload as unknown as Record<string, unknown>
        );
      }
    }

    return {
      submission,
      execution,
      ...(telemetryBarrier ? { telemetryBarrier } : {}),
    };
  }

  private async prepareAndExecute(
    sessionId: string,
    userId: string,
    executionMode: ExecutionMode,
    inlinePatch?: string,
    onValidated?: () => void,
    checkpointId?: string
  ): Promise<{ session: SessionEntity; gitPatch: string; execution: ExecutionResponse }> {
    const session = await this.sessionRepo.findOwnedById(sessionId, userId);
    if (!session) {
      throw new NotFoundError('Session not found');
    }
    if (session.status !== 'ACTIVE') {
      throw new ConflictError('Session has already been submitted');
    }
    if (session.expiresAt) {
      const graceMs = executionMode === 'HIDDEN_SUBMIT' ? SUBMIT_EXPIRY_GRACE_MS : 0;
      if (Date.now() > Date.parse(session.expiresAt) + graceMs) {
        throw new ConflictError('Assessment time limit has expired', 'SESSION_EXPIRED');
      }
    }

    if (this.inFlightSessions.has(session.id)) {
      throw new ConflictError('An execution is already in progress for this session');
    }
    this.inFlightSessions.add(session.id);

    try {
      const challenge = await this.challengeRepo.findById(session.challengeId);
      if (!challenge) {
        throw new NotFoundError('Challenge not found');
      }

      let gitPatch: string;
      if (checkpointId !== undefined) {
        const checkpoint = this.checkpointRepo
          ? await this.checkpointRepo.findByIdForSession(session.id, checkpointId)
          : null;
        if (!checkpoint) {
          throw new NotFoundError('Checkpoint not found');
        }
        onValidated?.();
        gitPatch = checkpoint.gitPatch;
      } else if (inlinePatch !== undefined) {
        onValidated?.();
        // Enforce the same maxPatchBytes invariant via savePatch before executing.
        await this.patchStore.savePatch(session.id, inlinePatch);
        gitPatch = inlinePatch;
      } else {
        onValidated?.();
        gitPatch = (await this.patchStore.getPatch(session.id)) ?? '';
      }

      const execution = await this.workerPool.execute({
        challengeId: challenge.slug,
        sessionId: session.id,
        gitPatch,
        executionMode,
        bannedPaths: challenge.bannedPaths,
      });

      return { session, gitPatch, execution };
    } finally {
      this.inFlightSessions.delete(session.id);
    }
  }
}
