import crypto from 'node:crypto';
import {
  MAX_CHECKPOINT_LABEL_LENGTH,
  MAX_SESSION_CHECKPOINTS,
  type CreateCheckpointRequest,
  type GitCheckpointTelemetryPayload,
  type ListCheckpointsResponse,
  type SessionCheckpointRecord,
} from '@codeforge/shared-types';
import {
  ConflictError,
  NotFoundError,
  PayloadTooLargeError,
  ValidationError,
} from '../errors/app-error';
import type { ICheckpointRepository } from '../repositories/checkpoint-repository';
import type { ISessionRepository } from '../repositories/session-repository';
import type { ITelemetryRepository } from '../repositories/telemetry-repository';
import type { IPatchStore } from '../stores/patch-store';
import type { TelemetryService } from './telemetry-service';

export interface UnifiedDiffSummary {
  filesTouched: string[];
  locDelta: number;
  patchBytes: number;
}

export interface CheckpointServiceConfig {
  maxPatchBytes: number;
  maxCheckpoints?: number;
}

const HUNK_HEADER_REGEX = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function extractDiffHeaderPath(rawHeader: string, prefixToStrip: string): string | null {
  const withoutPrefix = rawHeader.startsWith(prefixToStrip)
    ? rawHeader.slice(prefixToStrip.length)
    : rawHeader.slice(4);
  const pathPart = withoutPrefix.split('\t')[0]?.trim() ?? '';
  if (!pathPart || pathPart === '/dev/null') {
    return null;
  }
  return pathPart;
}

export function computePatchDiffHash(gitPatch: string): string {
  return crypto.createHash('sha256').update(gitPatch, 'utf8').digest('hex');
}

export function summarizeUnifiedDiff(gitPatch: string): UnifiedDiffSummary {
  const patchBytes = Buffer.byteLength(gitPatch, 'utf8');
  if (gitPatch.length === 0) {
    return {
      filesTouched: [],
      locDelta: 0,
      patchBytes: 0,
    };
  }

  const filesSet = new Set<string>();
  let linesAdded = 0;
  let linesRemoved = 0;
  let pendingMinusPath: string | null = null;
  let oldRemaining = 0;
  let newRemaining = 0;

  const lines = gitPatch.split(/\r?\n/);
  for (const line of lines) {
    if (oldRemaining > 0 || newRemaining > 0) {
      if (line.startsWith('+')) {
        linesAdded += 1;
        newRemaining = Math.max(0, newRemaining - 1);
        continue;
      }
      if (line.startsWith('-')) {
        linesRemoved += 1;
        oldRemaining = Math.max(0, oldRemaining - 1);
        continue;
      }
      if (line.startsWith(' ')) {
        oldRemaining = Math.max(0, oldRemaining - 1);
        newRemaining = Math.max(0, newRemaining - 1);
        continue;
      }
      if (line.startsWith('\\')) {
        // "\ No newline at end of file" metadata line belongs to the hunk without consuming line counts.
        continue;
      }
      // Unrecognized/new header line exits hunk tracking cleanly.
      oldRemaining = 0;
      newRemaining = 0;
    }

    const hunkMatch = HUNK_HEADER_REGEX.exec(line);
    if (hunkMatch) {
      oldRemaining = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      newRemaining = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      continue;
    }

    if (line.startsWith('diff --git ')) {
      pendingMinusPath = null;
      continue;
    }

    if (line.startsWith('--- ')) {
      pendingMinusPath = line.startsWith('--- /dev/null')
        ? null
        : extractDiffHeaderPath(line, '--- a/');
      continue;
    }

    if (line.startsWith('+++ ')) {
      if (line.startsWith('+++ /dev/null')) {
        if (pendingMinusPath) {
          filesSet.add(pendingMinusPath);
        }
      } else {
        const addedOrModifiedPath = extractDiffHeaderPath(line, '+++ b/');
        if (addedOrModifiedPath) {
          filesSet.add(addedOrModifiedPath);
        }
      }
      pendingMinusPath = null;
      continue;
    }

    if (line.startsWith('+')) {
      linesAdded += 1;
    } else if (line.startsWith('-')) {
      linesRemoved += 1;
    }
  }

  return {
    filesTouched: Array.from(filesSet),
    locDelta: linesAdded - linesRemoved,
    patchBytes,
  };
}

export class CheckpointService {
  private readonly sessionRepo: ISessionRepository;
  private readonly patchStore: IPatchStore;
  private readonly checkpointRepo: ICheckpointRepository;
  private readonly telemetryRepo: ITelemetryRepository;
  private readonly telemetryService: TelemetryService;
  private readonly maxPatchBytes: number;
  private readonly maxCheckpoints: number;

  constructor(
    sessionRepo: ISessionRepository,
    patchStore: IPatchStore,
    checkpointRepo: ICheckpointRepository,
    telemetryRepo: ITelemetryRepository,
    telemetryService: TelemetryService,
    config: CheckpointServiceConfig
  ) {
    this.sessionRepo = sessionRepo;
    this.patchStore = patchStore;
    this.checkpointRepo = checkpointRepo;
    this.telemetryRepo = telemetryRepo;
    this.telemetryService = telemetryService;
    this.maxPatchBytes = config.maxPatchBytes;
    this.maxCheckpoints = config.maxCheckpoints ?? MAX_SESSION_CHECKPOINTS;
  }

  async listCheckpoints(sessionId: string, userId: string): Promise<ListCheckpointsResponse> {
    const session = await this.sessionRepo.findOwnedById(sessionId, userId);
    if (!session) {
      throw new NotFoundError('Session not found');
    }

    const checkpoints = await this.checkpointRepo.listBySession(session.id);
    return {
      sessionId: session.id,
      maxCheckpoints: this.maxCheckpoints,
      checkpoints,
    };
  }

  async createCheckpoint(
    sessionId: string,
    userId: string,
    input: CreateCheckpointRequest
  ): Promise<SessionCheckpointRecord> {
    const session = await this.sessionRepo.findOwnedById(sessionId, userId);
    if (!session) {
      throw new NotFoundError('Session not found');
    }

    if (session.status !== 'ACTIVE') {
      throw new ConflictError(
        'Cannot save checkpoint for a non-active session',
        'SESSION_NOT_ACTIVE'
      );
    }

    if (session.expiresAt && Date.now() > Date.parse(session.expiresAt)) {
      throw new ConflictError('Assessment time limit has expired', 'SESSION_EXPIRED');
    }

    let normalizedLabel: string | undefined;
    if (input.label !== undefined) {
      const trimmed = input.label.trim();
      if (trimmed.length > MAX_CHECKPOINT_LABEL_LENGTH) {
        throw new ValidationError(
          `Checkpoint label exceeds maximum length of ${MAX_CHECKPOINT_LABEL_LENGTH} characters`
        );
      }
      normalizedLabel = trimmed.length > 0 ? trimmed : undefined;
    }

    const hasInlinePatch = input.gitPatch !== undefined;
    const gitPatch = hasInlinePatch
      ? input.gitPatch!
      : ((await this.patchStore.getPatch(session.id)) ?? '');

    const { filesTouched, locDelta, patchBytes } = summarizeUnifiedDiff(gitPatch);
    if (patchBytes > this.maxPatchBytes) {
      throw new PayloadTooLargeError(
        `Patch size (${patchBytes} bytes) exceeds limit of ${this.maxPatchBytes} bytes`
      );
    }

    const diffHash = computePatchDiffHash(gitPatch);
    const { publicTestsPassed, publicTestsFailed } = await this.resolveVerifiedPublicTestStatus(
      session.id,
      diffHash
    );

    const checkpoint = await this.checkpointRepo.createCheckpointAtomically({
      sessionId: session.id,
      maxCheckpoints: this.maxCheckpoints,
      label: normalizedLabel,
      gitPatch,
      diffHash,
      patchBytes,
      filesTouched,
      locDelta,
      publicTestsPassed,
      publicTestsFailed,
    });

    if (hasInlinePatch) {
      await this.patchStore.savePatch(session.id, gitPatch);
    }

    const telemetryPayload: GitCheckpointTelemetryPayload = {
      checkpointId: checkpoint.id,
      checkpointIndex: checkpoint.checkpointIndex,
      label: checkpoint.label,
      diffHash: checkpoint.diffHash,
      patchBytes: checkpoint.patchBytes,
      filesTouched: checkpoint.filesTouched,
      locDelta: checkpoint.locDelta,
      publicTestsPassed: checkpoint.publicTestsPassed,
      publicTestsFailed: checkpoint.publicTestsFailed,
      isUserSaved: true,
    };

    await this.telemetryService.recordServerEvent(
      session.id,
      'GIT_CHECKPOINT',
      telemetryPayload as unknown as Record<string, unknown>
    );

    return checkpoint;
  }

  private async resolveVerifiedPublicTestStatus(
    sessionId: string,
    diffHash: string
  ): Promise<{ publicTestsPassed: number | null; publicTestsFailed: number | null }> {
    const serverEvents = await this.telemetryRepo.listBySession(sessionId, {
      source: 'SERVER',
      limit: 1000,
    });

    for (let i = serverEvents.length - 1; i >= 0; i -= 1) {
      const event = serverEvents[i];
      if (
        event.eventType === 'TEST_EXECUTION' &&
        event.payload.mode === 'PUBLIC_RUN' &&
        event.payload.diffHash === diffHash
      ) {
        const status = typeof event.payload.status === 'string' ? event.payload.status : '';
        if (status === 'SERVER_FAILURE') {
          return { publicTestsPassed: null, publicTestsFailed: null };
        }
        const rawPassed = Number(event.payload.publicPassedCount ?? event.payload.passedCount ?? 0);
        const rawFailed = Number(event.payload.failedCount ?? 0);
        const safePassed = Number.isFinite(rawPassed) && rawPassed >= 0 ? rawPassed : 0;
        let safeFailed = Number.isFinite(rawFailed) && rawFailed >= 0 ? rawFailed : 0;
        // Compile/runtime/timeout/AST failures may report failedCount=0; never mark non-PASSED runs as 0 failed.
        if (status !== 'PASSED' && safeFailed === 0) {
          safeFailed = 1;
        }
        return {
          publicTestsPassed: safePassed,
          publicTestsFailed: safeFailed,
        };
      }
    }

    return {
      publicTestsPassed: null,
      publicTestsFailed: null,
    };
  }
}
