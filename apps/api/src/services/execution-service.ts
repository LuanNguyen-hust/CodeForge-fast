import {
  ExecutionStatus,
  type AstDiffSummary,
  type ExecutionMode,
  type ExecutionResponse,
  type SubmitSolutionResponse,
} from '@codeforge/shared-types';
import { ConflictError, NotFoundError } from '../errors/app-error';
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

export class ExecutionService {
  private readonly sessionRepo: ISessionRepository;
  private readonly challengeRepo: IChallengeRepository;
  private readonly patchStore: IPatchStore;
  private readonly workerPool: WorkerPoolService;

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

    const submission = await this.sessionRepo.submitSessionAtomically({
      sessionId,
      userId,
      submittedAt: new Date(),
      finalGitDiff: gitPatch,
      executionStatus: execution.status,
      deterministicPass: execution.status === ExecutionStatus.PASSED,
      publicTestsPassed: execution.publicPassedCount ?? 0,
      hiddenTestsPassed: execution.hiddenPassedCount ?? execution.passedCount,
      peakMemoryKb: execution.peakMemoryKb,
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
  }
}
