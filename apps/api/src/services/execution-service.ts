import {
  ExecutionStatus,
  type AstDiffSummary,
  type ExecutionMode,
  type ExecutionResponse,
  type SubmitSolutionResponse,
} from '@codeforge/shared-types';
import { ConflictError, NotFoundError, ServiceUnavailableError } from '../errors/app-error';
import type { IChallengeRepository } from '../repositories/challenge-repository';
import type { ISessionRepository } from '../repositories/session-repository';
import type { IPatchStore } from '../stores/patch-store';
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

export class ExecutionService {
  private readonly sessionRepo: ISessionRepository;
  private readonly challengeRepo: IChallengeRepository;
  private readonly patchStore: IPatchStore;
  private readonly workerPool: WorkerPoolService;
  private readonly inFlightSessions = new Set<string>();

  constructor(
    sessionRepo: ISessionRepository,
    challengeRepo: IChallengeRepository,
    patchStore: IPatchStore,
    workerPool: WorkerPoolService
  ) {
    this.sessionRepo = sessionRepo;
    this.challengeRepo = challengeRepo;
    this.patchStore = patchStore;
    this.workerPool = workerPool;
  }

  async runPublic(
    sessionId: string,
    userId: string,
    inlinePatch?: string
  ): Promise<ExecutionResponse> {
    const { execution } = await this.prepareAndExecute(
      sessionId,
      userId,
      'PUBLIC_RUN',
      inlinePatch
    );
    return execution;
  }

  async submitSolution(
    sessionId: string,
    userId: string,
    inlinePatch?: string
  ): Promise<SubmitSolutionResponse> {
    const { gitPatch, execution } = await this.prepareAndExecute(
      sessionId,
      userId,
      'HIDDEN_SUBMIT',
      inlinePatch
    );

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

    return { submission, execution };
  }

  private async prepareAndExecute(
    sessionId: string,
    userId: string,
    executionMode: ExecutionMode,
    inlinePatch?: string
  ): Promise<{ gitPatch: string; execution: ExecutionResponse }> {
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
      if (inlinePatch !== undefined) {
        // Enforce the same maxPatchBytes invariant via savePatch before executing.
        await this.patchStore.savePatch(session.id, inlinePatch);
        gitPatch = inlinePatch;
      } else {
        gitPatch = (await this.patchStore.getPatch(session.id)) ?? '';
      }

      const execution = await this.workerPool.execute({
        challengeId: challenge.slug,
        sessionId: session.id,
        gitPatch,
        executionMode,
        bannedPaths: challenge.bannedPaths,
      });

      return { gitPatch, execution };
    } finally {
      this.inFlightSessions.delete(session.id);
    }
  }
}
