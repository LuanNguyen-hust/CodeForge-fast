import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  MAX_CHECKPOINT_LABEL_LENGTH,
  MAX_SESSION_CHECKPOINTS,
  type ChallengeSummary,
  type ExecutionMode,
  type ExecutionResponse,
  type SessionCheckpointRecord,
  type SessionMode,
  type SessionSummary,
  type SubmissionRecord,
  type SubmitSolutionResponse,
} from '@codeforge/shared-types';
import {
  ApiClientError,
  type ICodeForgeApiClient,
} from '../lib/api-client';
import { createDefaultApiClient } from '../lib/auth-headers';
import { loadWebConfig, type WebConfig } from '../lib/config';
import {
  PatchSyncScheduler,
  type PatchSyncStatus,
} from '../lib/patch-sync-scheduler';
import {
  TelemetryBatcher,
  type TelemetryStorage,
} from '../lib/telemetry-batcher';
import {
  applyUnifiedPatchToBuffers,
  generateUnifiedDiffWithStats,
  type DiffStats,
} from '../lib/unified-diff';

export interface WorkspaceFileBuffer {
  path: string;
  originalContent: string;
  content: string;
  readOnly: boolean;
  isDirty: boolean;
}

export interface ExecutionLogEntry {
  id: string;
  mode: ExecutionMode;
  timestamp: string;
  response: ExecutionResponse;
}

export interface OpenChallengeParams {
  challengeSlug: string;
  mode?: SessionMode;
  existingSessionId?: string;
  seedPatch?: string;
  preserveOpenTabs?: readonly string[];
  preserveActiveFilePath?: string | null;
}

export interface ExecutionErrorInfo {
  title: string;
  message: string;
  statusCode?: number;
  code?: string;
  retryAfterSeconds?: number;
}

export interface WorkspaceStoreState {
  workspaceStatus: 'idle' | 'loading' | 'ready' | 'error';
  workspaceError: string | null;
  challenge: ChallengeSummary | null;
  session: SessionSummary | null;
  files: Record<string, WorkspaceFileBuffer>;
  fileOrder: string[];
  openTabs: string[];
  activeFilePath: string | null;
  editorViewMode: 'code' | 'diff';
  currentPatch: string;
  diffStats: DiffStats;
  patchRevision: number;
  syncStatus: PatchSyncStatus;
  syncError: string | null;
  executionPhase: 'idle' | 'running' | 'submitting';
  executionError: string | null;
  executionErrorInfo: ExecutionErrorInfo | null;
  lastExecution: ExecutionResponse | null;
  executionHistory: ExecutionLogEntry[];
  lastSubmission: SubmissionRecord | null;
  checkpoints: SessionCheckpointRecord[];
  maxCheckpoints: number;
  checkpointsLoading: boolean;
  checkpointSaving: boolean;
  checkpointError: string | null;

  openChallengeWorkspace: (params: OpenChallengeParams) => Promise<void>;
  selectFile: (path: string) => void;
  closeTab: (path: string) => void;
  setEditorViewMode: (mode: 'code' | 'diff') => void;
  updateFileContent: (path: string, nextContent: string) => void;
  recordEditorPaste: (filePath: string, pastedChars: number) => void;
  recordLifecycleState: (
    state: 'ACTIVE' | 'HIDDEN' | 'IDLE' | 'RESUMED',
    reason?: string
  ) => void;
  flushTelemetry: (keepalive?: boolean) => Promise<void>;
  revertFile: (path: string) => void;
  revertAllFiles: () => void;
  flushPatchSync: () => Promise<void>;
  runCode: () => Promise<ExecutionResponse | null>;
  submitSolution: (checkpointId?: string) => Promise<SubmitSolutionResponse | null>;
  saveCheckpoint: (label?: string) => Promise<SessionCheckpointRecord | null>;
  restoreCheckpoint: (checkpointId: string) => boolean;
  clearCheckpointError: () => void;
  clearExecutionError: () => void;
  dispose: () => void;
}

export interface WorkspaceStoreDeps {
  apiClient: ICodeForgeApiClient;
  config: WebConfig;
  maxHistoryEntries?: number;
  telemetryStorage?: TelemetryStorage | null;
}

export type WorkspaceStoreApi = StoreApi<WorkspaceStoreState>;

function mapExecutionError(err: unknown, fallbackMessage: string): ExecutionErrorInfo {
  if (err instanceof ApiClientError) {
    const retryNote =
      err.retryAfterSeconds !== undefined ? ` Retry in ${err.retryAfterSeconds} seconds.` : '';
    const titleByStatus: Record<number, string> = {
      401: '401 Unauthorized',
      408: '408 Request Timeout',
      409: '409 Conflict',
      413: '413 Payload Too Large',
      429: '429 Too Many Requests',
      503: '503 Service Unavailable',
    };
    const title =
      titleByStatus[err.statusCode] ??
      (err.statusCode > 0 ? `HTTP ${err.statusCode}` : err.code || fallbackMessage);
    return {
      title,
      message: `${err.message}${retryNote}`,
      statusCode: err.statusCode,
      code: err.code,
      retryAfterSeconds: err.retryAfterSeconds,
    };
  }

  return {
    title: fallbackMessage,
    message: err instanceof Error ? err.message : fallbackMessage,
  };
}

const EMPTY_DIFF_STATS: DiffStats = {
  modifiedFileCount: 0,
  linesAdded: 0,
  linesRemoved: 0,
  patchBytes: 0,
};

function buildDiffAndStatsFromRecord(
  files: Record<string, WorkspaceFileBuffer>,
  fileOrder: readonly string[]
): { patch: string; stats: DiffStats } {
  return generateUnifiedDiffWithStats(
    fileOrder.map((path) => {
      const f = files[path];
      return {
        path: f.path,
        originalContent: f.originalContent,
        content: f.content,
      };
    })
  );
}

function buildFilesFromUnifiedPatch(
  prevFiles: Record<string, WorkspaceFileBuffer>,
  fileOrder: readonly string[],
  gitPatch: string
): {
  files: Record<string, WorkspaceFileBuffer>;
  changedEntries: Array<{ path: string; prev: string; next: string }>;
  failedPaths: string[];
} {
  const baselineFiles = fileOrder.map((path) => ({
    path,
    content: prevFiles[path].originalContent,
  }));
  const rehydrated = applyUnifiedPatchToBuffers(baselineFiles, gitPatch);
  const nextFiles: Record<string, WorkspaceFileBuffer> = {};
  const changedEntries: Array<{ path: string; prev: string; next: string }> = [];

  for (const path of fileOrder) {
    const prevFile = prevFiles[path];
    const nextContent = rehydrated.files[path] ?? prevFile.originalContent;
    if (nextContent !== prevFile.content) {
      changedEntries.push({ path, prev: prevFile.content, next: nextContent });
    }
    nextFiles[path] = {
      ...prevFile,
      content: nextContent,
      isDirty: nextContent !== prevFile.originalContent,
    };
  }

  return {
    files: nextFiles,
    changedEntries,
    failedPaths: rehydrated.failedPaths,
  };
}

export function createWorkspaceStore(deps: WorkspaceStoreDeps): WorkspaceStoreApi {
  const maxHistoryEntries = deps.maxHistoryEntries ?? 25;
  let openSequence = 0;
  let openAbortController: AbortController | null = null;
  let executionAbortController: AbortController | null = null;
  let logSeq = 0;

  let store!: WorkspaceStoreApi;

  const scheduler = new PatchSyncScheduler({
    debounceMs: deps.config.patchSyncDebounceMs,
    maxPatchBytes: deps.config.maxPatchBytes,
    syncFn: async (patch, signal) => {
      const session = store.getState().session;
      if (!session || session.status !== 'ACTIVE') {
        return;
      }
      await deps.apiClient.syncPatch(session.id, patch, signal);
    },
    onStateChange: (snapshot) => {
      store.setState({
        syncStatus: snapshot.status,
        syncError: snapshot.error,
      });
    },
  });

  const telemetryBatcher = new TelemetryBatcher({
    storage: deps.telemetryStorage,
    sendBatch: async (request, options) => {
      if (!deps.apiClient.ingestTelemetry) {
        const highestSeqId = request.events.reduce(
          (max, evt) => Math.max(max, evt.seqId),
          0
        );
        return {
          accepted: request.events.length,
          sessionId: request.sessionId,
          highestSeqId,
          receivedAt: new Date().toISOString(),
        };
      }
      return deps.apiClient.ingestTelemetry(request, {
        keepalive: options?.keepalive,
      });
    },
  });

  store = createStore<WorkspaceStoreState>((set, get) => ({
    workspaceStatus: 'idle',
    workspaceError: null,
    challenge: null,
    session: null,
    files: {},
    fileOrder: [],
    openTabs: [],
    activeFilePath: null,
    editorViewMode: 'code',
    currentPatch: '',
    diffStats: EMPTY_DIFF_STATS,
    patchRevision: 0,
    syncStatus: 'idle',
    syncError: null,
    executionPhase: 'idle',
    executionError: null,
    executionErrorInfo: null,
    lastExecution: null,
    executionHistory: [],
    lastSubmission: null,
    checkpoints: [],
    maxCheckpoints: MAX_SESSION_CHECKPOINTS,
    checkpointsLoading: false,
    checkpointSaving: false,
    checkpointError: null,

    async openChallengeWorkspace(params: OpenChallengeParams): Promise<void> {
      const seq = ++openSequence;
      openAbortController?.abort();
      openAbortController = new AbortController();
      const signal = openAbortController.signal;

      scheduler.reset(0);
      telemetryBatcher.dispose();
      executionAbortController?.abort();
      executionAbortController = null;

      set({
        workspaceStatus: 'loading',
        workspaceError: null,
        challenge: null,
        session: null,
        files: {},
        fileOrder: [],
        openTabs: [],
        activeFilePath: null,
        editorViewMode: 'code',
        currentPatch: '',
        diffStats: EMPTY_DIFF_STATS,
        patchRevision: 0,
        syncStatus: 'idle',
        syncError: null,
        executionPhase: 'idle',
        executionError: null,
        executionErrorInfo: null,
        lastExecution: null,
        executionHistory: [],
        lastSubmission: null,
        checkpoints: [],
        maxCheckpoints: MAX_SESSION_CHECKPOINTS,
        checkpointsLoading: false,
        checkpointSaving: false,
        checkpointError: null,
      });

      try {
        const challenge = await deps.apiClient.getChallenge(params.challengeSlug, signal);
        if (seq !== openSequence || signal.aborted) {
          return;
        }

        const session = params.existingSessionId
          ? await deps.apiClient.getSession(params.existingSessionId, signal)
          : await deps.apiClient.createSession(
              {
                challengeSlug: challenge.slug,
                mode: params.mode ?? 'B2C_TRAIN',
              },
              signal
            );

        if (seq !== openSequence || signal.aborted) {
          return;
        }

        if (session.challengeSlug !== challenge.slug) {
          throw new Error(
            `Session belongs to '${session.challengeSlug}', expected '${challenge.slug}'`
          );
        }

        const initialPatch = params.existingSessionId
          ? (session.currentPatch ?? '')
          : (params.seedPatch ?? '');
        const rehydrated = applyUnifiedPatchToBuffers(challenge.files, initialPatch);

        const files: Record<string, WorkspaceFileBuffer> = {};
        const fileOrder: string[] = [];
        for (const baseFile of challenge.files) {
          const restoredContent = rehydrated.files[baseFile.path] ?? baseFile.content;
          files[baseFile.path] = {
            path: baseFile.path,
            originalContent: baseFile.content,
            content: restoredContent,
            readOnly: baseFile.readOnly,
            isDirty: restoredContent !== baseFile.content,
          };
          fileOrder.push(baseFile.path);
        }

        const defaultActive =
          fileOrder.find(
            (p) => p.startsWith('src/') && !files[p].readOnly && !p.endsWith('/__init__.py')
          ) ??
          fileOrder.find((p) => !files[p].readOnly) ??
          fileOrder[0] ??
          null;

        const preservedTabs = (params.preserveOpenTabs ?? []).filter((p) => p in files);
        const preferredActive =
          params.preserveActiveFilePath && params.preserveActiveFilePath in files
            ? params.preserveActiveFilePath
            : preservedTabs[0] ?? defaultActive;
        const initialTabs =
          preservedTabs.length > 0
            ? preferredActive && !preservedTabs.includes(preferredActive)
              ? [...preservedTabs, preferredActive]
              : preservedTabs
            : preferredActive
              ? [preferredActive]
              : [];

        const { patch: normalizedPatch, stats: initialDiffStats } = buildDiffAndStatsFromRecord(
          files,
          fileOrder
        );

        let initialSyncStatus: PatchSyncStatus =
          initialPatch.length > 0 ? 'synced' : 'idle';
        let initialSyncError: string | null = null;
        let initialRevision = 0;

        if (!params.existingSessionId && normalizedPatch.length > 0) {
          initialRevision = 1;
          scheduler.seedPending(normalizedPatch, initialRevision);
          try {
            await deps.apiClient.syncPatch(session.id, normalizedPatch, signal);
            if (seq !== openSequence || signal.aborted) {
              return;
            }
            scheduler.reset(initialRevision);
            initialSyncStatus = 'synced';
          } catch (syncErr) {
            if (seq !== openSequence || signal.aborted) {
              return;
            }
            initialSyncStatus = 'error';
            initialSyncError =
              syncErr instanceof Error ? syncErr.message : 'Failed to sync seeded patch';
          }
        }

        const { files: _omitFiles, ...challengeSummary } = challenge;
        set({
          workspaceStatus: 'ready',
          workspaceError:
            rehydrated.failedPaths.length > 0
              ? `Could not re-apply saved patch cleanly for: ${rehydrated.failedPaths.join(', ')}`
              : null,
          challenge: challengeSummary,
          session,
          files,
          fileOrder,
          openTabs: initialTabs,
          activeFilePath: preferredActive,
          editorViewMode: 'code',
          currentPatch: normalizedPatch,
          diffStats: initialDiffStats,
          patchRevision: initialRevision,
          syncStatus: initialSyncStatus,
          syncError: initialSyncError,
          executionPhase: 'idle',
          executionError: null,
          executionErrorInfo: null,
          lastExecution: null,
          executionHistory: [],
          lastSubmission: session.latestSubmission ?? null,
          checkpoints: [],
          maxCheckpoints: MAX_SESSION_CHECKPOINTS,
          checkpointsLoading: Boolean(deps.apiClient.listCheckpoints),
          checkpointSaving: false,
          checkpointError: null,
        });

        if (session.status === 'ACTIVE') {
          telemetryBatcher.attachSession(
            session.id,
            session.mode,
            session.lastFlushedSeqId
          );
          if (preferredActive) {
            telemetryBatcher.recordFileFocus(preferredActive, 'code');
          }
        } else {
          telemetryBatcher.dispose();
        }

        if (deps.apiClient.listCheckpoints) {
          try {
            const listRes = await deps.apiClient.listCheckpoints(session.id, signal);
            if (seq !== openSequence || signal.aborted || get().session?.id !== session.id) {
              return;
            }
            const sorted = [...listRes.checkpoints].sort(
              (a, b) => a.checkpointIndex - b.checkpointIndex
            );
            set({
              checkpoints: sorted,
              maxCheckpoints: listRes.maxCheckpoints,
              checkpointsLoading: false,
            });
          } catch (cpErr) {
            if (seq !== openSequence || signal.aborted || get().session?.id !== session.id) {
              return;
            }
            set({
              checkpointsLoading: false,
              checkpointError:
                cpErr instanceof Error ? cpErr.message : 'Failed to load checkpoints',
            });
          }
        }
      } catch (err) {
        if (seq !== openSequence || signal.aborted) {
          return;
        }
        set({
          workspaceStatus: 'error',
          workspaceError:
            err instanceof Error ? err.message : 'Failed to load challenge workspace',
        });
      }
    },

    selectFile(filePath: string): void {
      const state = get();
      if (!(filePath in state.files)) {
        return;
      }
      const nextTabs = state.openTabs.includes(filePath)
        ? state.openTabs
        : [...state.openTabs, filePath];
      set({
        activeFilePath: filePath,
        openTabs: nextTabs,
      });
      if (state.workspaceStatus === 'ready' && state.session?.status === 'ACTIVE') {
        telemetryBatcher.recordFileFocus(filePath, state.editorViewMode);
      }
    },

    closeTab(filePath: string): void {
      const state = get();
      if (!state.openTabs.includes(filePath)) {
        return;
      }
      const nextTabs = state.openTabs.filter((p) => p !== filePath);
      let nextActive = state.activeFilePath;
      if (state.activeFilePath === filePath) {
        const closedIdx = state.openTabs.indexOf(filePath);
        nextActive = nextTabs[closedIdx] ?? nextTabs[closedIdx - 1] ?? null;
      }
      set({
        openTabs: nextTabs,
        activeFilePath: nextActive,
      });
    },

    setEditorViewMode(mode: 'code' | 'diff'): void {
      const state = get();
      set({ editorViewMode: mode });
      if (
        state.workspaceStatus === 'ready' &&
        state.session?.status === 'ACTIVE' &&
        state.activeFilePath
      ) {
        telemetryBatcher.recordFileFocus(state.activeFilePath, mode);
      }
    },

    updateFileContent(filePath: string, nextContent: string): void {
      const state = get();
      if (
        state.workspaceStatus !== 'ready' ||
        state.session?.status !== 'ACTIVE' ||
        state.executionPhase === 'submitting'
      ) {
        return;
      }
      const target = state.files[filePath];
      if (!target || target.readOnly || target.content === nextContent) {
        return;
      }

      const nextFiles: Record<string, WorkspaceFileBuffer> = {
        ...state.files,
        [filePath]: {
          ...target,
          content: nextContent,
          isDirty: nextContent !== target.originalContent,
        },
      };
      const { patch: nextPatch, stats: nextStats } = buildDiffAndStatsFromRecord(
        nextFiles,
        state.fileOrder
      );
      const nextRevision = state.patchRevision + 1;

      set({
        files: nextFiles,
        currentPatch: nextPatch,
        diffStats: nextStats,
        patchRevision: nextRevision,
      });
      scheduler.schedule(nextPatch, nextRevision);
      telemetryBatcher.recordEditActivity(filePath, target.content, nextContent);
    },

    recordEditorPaste(filePath: string, pastedChars: number): void {
      const state = get();
      if (
        state.workspaceStatus !== 'ready' ||
        state.session?.status !== 'ACTIVE' ||
        state.executionPhase === 'submitting'
      ) {
        return;
      }
      const target = state.files[filePath];
      if (!target || target.readOnly) {
        return;
      }
      telemetryBatcher.recordPaste(filePath, pastedChars);
    },

    recordLifecycleState(
      lifecycleState: 'ACTIVE' | 'HIDDEN' | 'IDLE' | 'RESUMED',
      reason?: string
    ): void {
      const state = get();
      if (state.workspaceStatus !== 'ready' || state.session?.status !== 'ACTIVE') {
        return;
      }
      telemetryBatcher.recordLifecycle(lifecycleState, reason);
    },

    async flushTelemetry(keepalive?: boolean): Promise<void> {
      await telemetryBatcher
        .flushNow(keepalive !== undefined ? { keepalive } : undefined)
        .catch(() => undefined);
    },

    revertFile(filePath: string): void {
      const state = get();
      if (
        state.workspaceStatus !== 'ready' ||
        state.session?.status !== 'ACTIVE' ||
        state.executionPhase === 'submitting'
      ) {
        return;
      }
      const target = state.files[filePath];
      if (!target || !target.isDirty) {
        return;
      }

      const nextFiles: Record<string, WorkspaceFileBuffer> = {
        ...state.files,
        [filePath]: {
          ...target,
          content: target.originalContent,
          isDirty: false,
        },
      };
      const { patch: nextPatch, stats: nextStats } = buildDiffAndStatsFromRecord(
        nextFiles,
        state.fileOrder
      );
      const nextRevision = state.patchRevision + 1;

      set({
        files: nextFiles,
        currentPatch: nextPatch,
        diffStats: nextStats,
        patchRevision: nextRevision,
      });
      scheduler.schedule(nextPatch, nextRevision);
      telemetryBatcher.recordEditActivity(filePath, target.content, target.originalContent);
    },

    revertAllFiles(): void {
      const state = get();
      if (
        state.workspaceStatus !== 'ready' ||
        state.session?.status !== 'ACTIVE' ||
        state.executionPhase === 'submitting'
      ) {
        return;
      }
      const nextFiles: Record<string, WorkspaceFileBuffer> = {};
      const revertedEntries: Array<{ path: string; prev: string; next: string }> = [];
      for (const path of state.fileOrder) {
        const f = state.files[path];
        if (f.isDirty) {
          revertedEntries.push({ path, prev: f.content, next: f.originalContent });
        }
        nextFiles[path] = {
          ...f,
          content: f.originalContent,
          isDirty: false,
        };
      }
      if (revertedEntries.length === 0) {
        return;
      }

      const nextRevision = state.patchRevision + 1;
      set({
        files: nextFiles,
        currentPatch: '',
        diffStats: EMPTY_DIFF_STATS,
        patchRevision: nextRevision,
      });
      scheduler.schedule('', nextRevision);
      for (const entry of revertedEntries) {
        telemetryBatcher.recordEditActivity(entry.path, entry.prev, entry.next);
      }
    },

    async flushPatchSync(): Promise<void> {
      await scheduler.flushNow();
    },

    async runCode(): Promise<ExecutionResponse | null> {
      const state = get();
      if (
        state.workspaceStatus !== 'ready' ||
        !state.session ||
        state.session.status !== 'ACTIVE' ||
        state.executionPhase !== 'idle'
      ) {
        return null;
      }

      const openSeq = openSequence;
      executionAbortController?.abort();
      executionAbortController = new AbortController();
      const signal = executionAbortController.signal;
      const sessionId = state.session.id;

      set({
        executionPhase: 'running',
        executionError: null,
        executionErrorInfo: null,
      });

      try {
        await Promise.all([
          scheduler.flushNow(),
          telemetryBatcher.flushNow().catch(() => undefined),
        ]);
        if (signal.aborted || openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        const patchToRun = get().currentPatch;
        const response = await deps.apiClient.runPublicTests(sessionId, patchToRun, signal);
        if (signal.aborted || openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        const entry: ExecutionLogEntry = {
          id: `exec-${++logSeq}`,
          mode: 'PUBLIC_RUN',
          timestamp: new Date().toISOString(),
          response,
        };
        set((prev) => ({
          executionPhase: 'idle',
          lastExecution: response,
          executionHistory: [entry, ...prev.executionHistory].slice(0, maxHistoryEntries),
        }));
        return response;
      } catch (err) {
        if (signal.aborted || openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        const info = mapExecutionError(err, 'Test execution failed');
        set({
          executionPhase: 'idle',
          executionError: info.message,
          executionErrorInfo: info,
        });
        return null;
      }
    },

    async submitSolution(checkpointId?: string): Promise<SubmitSolutionResponse | null> {
      const state = get();
      if (
        state.workspaceStatus !== 'ready' ||
        !state.session ||
        state.session.status !== 'ACTIVE' ||
        state.executionPhase !== 'idle'
      ) {
        return null;
      }

      const targetCheckpoint = checkpointId
        ? state.checkpoints.find((c) => c.id === checkpointId) ?? null
        : null;
      if (checkpointId && !targetCheckpoint) {
        const info: ExecutionErrorInfo = {
          title: 'Checkpoint Not Found',
          message: `Selected checkpoint '${checkpointId}' was not found in this session.`,
        };
        set({
          executionError: info.message,
          executionErrorInfo: info,
        });
        return null;
      }

      const openSeq = openSequence;
      executionAbortController?.abort();
      executionAbortController = new AbortController();
      const signal = executionAbortController.signal;
      const sessionId = state.session.id;

      set({
        executionPhase: 'submitting',
        executionError: null,
        executionErrorInfo: null,
      });

      try {
        if (targetCheckpoint) {
          await telemetryBatcher.flushNow().catch(() => undefined);
        } else {
          await Promise.all([
            scheduler.flushNow(),
            telemetryBatcher.flushNow().catch(() => undefined),
          ]);
        }
        if (signal.aborted || openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        const expectedLastSeqId = telemetryBatcher.getLastEnqueuedSeqId();
        let result: SubmitSolutionResponse;
        if (targetCheckpoint) {
          result = await deps.apiClient.submitSolution(sessionId, undefined, signal, {
            checkpointId: targetCheckpoint.id,
            ...(expectedLastSeqId > 0 ? { expectedLastSeqId } : {}),
          });
        } else {
          const patchToSubmit = get().currentPatch;
          result =
            expectedLastSeqId > 0
              ? await deps.apiClient.submitSolution(sessionId, patchToSubmit, signal, {
                  expectedLastSeqId,
                })
              : await deps.apiClient.submitSolution(sessionId, patchToSubmit, signal);
        }
        if (signal.aborted || openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        scheduler.cancel();
        telemetryBatcher.clearSession(sessionId);

        const entry: ExecutionLogEntry = {
          id: `exec-${++logSeq}`,
          mode: 'HIDDEN_SUBMIT',
          timestamp: new Date().toISOString(),
          response: result.execution,
        };
        set((prev) => {
          let nextFiles = prev.files;
          let nextPatch = prev.currentPatch;
          let nextDiffStats = prev.diffStats;
          let nextSyncStatus = prev.syncStatus;
          let nextSyncError = prev.syncError;

          if (targetCheckpoint) {
            const applied = buildFilesFromUnifiedPatch(
              prev.files,
              prev.fileOrder,
              targetCheckpoint.gitPatch
            );
            if (applied.failedPaths.length === 0) {
              const computed = buildDiffAndStatsFromRecord(applied.files, prev.fileOrder);
              nextFiles = applied.files;
              nextPatch = computed.patch;
              nextDiffStats = computed.stats;
              nextSyncStatus = 'synced';
              nextSyncError = null;
            }
          }

          return {
            executionPhase: 'idle',
            session: prev.session
              ? {
                  ...prev.session,
                  status: 'SUBMITTED',
                  submittedAt: result.submission.createdAt,
                }
              : null,
            files: nextFiles,
            currentPatch: nextPatch,
            diffStats: nextDiffStats,
            syncStatus: nextSyncStatus,
            syncError: nextSyncError,
            lastExecution: result.execution,
            lastSubmission: result.submission,
            executionHistory: [entry, ...prev.executionHistory].slice(0, maxHistoryEntries),
          };
        });
        return result;
      } catch (err) {
        if (signal.aborted || openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        const info = mapExecutionError(err, 'Submission failed');
        set({
          executionPhase: 'idle',
          executionError: info.message,
          executionErrorInfo: info,
        });
        return null;
      }
    },

    async saveCheckpoint(label?: string): Promise<SessionCheckpointRecord | null> {
      const state = get();
      if (
        state.workspaceStatus !== 'ready' ||
        !state.session ||
        state.session.status !== 'ACTIVE' ||
        state.executionPhase === 'submitting' ||
        state.checkpointSaving
      ) {
        return null;
      }

      if (state.checkpoints.length >= state.maxCheckpoints) {
        set({
          checkpointError: `Maximum of ${state.maxCheckpoints} checkpoints reached.`,
        });
        return null;
      }

      const trimmed = label !== undefined ? label.trim() : '';
      if (trimmed.length > MAX_CHECKPOINT_LABEL_LENGTH) {
        set({
          checkpointError: `Checkpoint label must be ${MAX_CHECKPOINT_LABEL_LENGTH} characters or fewer.`,
        });
        return null;
      }

      if (!deps.apiClient.createCheckpoint) {
        set({
          checkpointError: 'Checkpoints API is not available.',
        });
        return null;
      }

      const openSeq = openSequence;
      const sessionId = state.session.id;

      set({
        checkpointSaving: true,
        checkpointError: null,
      });

      try {
        await Promise.all([
          scheduler.flushNow(),
          telemetryBatcher.flushNow().catch(() => undefined),
        ]);
        if (openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        if (get().session?.status !== 'ACTIVE') {
          set({ checkpointSaving: false });
          return null;
        }
        const created = await deps.apiClient.createCheckpoint(sessionId, {
          ...(trimmed ? { label: trimmed } : {}),
          gitPatch: get().currentPatch,
        });
        if (openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        set((prev) => ({
          checkpoints: [
            ...prev.checkpoints.filter((cp) => cp.id !== created.id),
            created,
          ].sort((a, b) => a.checkpointIndex - b.checkpointIndex),
          checkpointSaving: false,
          checkpointError: null,
        }));
        return created;
      } catch (err) {
        if (openSeq !== openSequence || get().session?.id !== sessionId) {
          return null;
        }
        set({
          checkpointSaving: false,
          checkpointError:
            err instanceof Error ? err.message : 'Failed to save checkpoint',
        });
        return null;
      }
    },

    restoreCheckpoint(checkpointId: string): boolean {
      const state = get();
      if (
        state.workspaceStatus !== 'ready' ||
        !state.session ||
        state.session.status !== 'ACTIVE' ||
        state.executionPhase !== 'idle'
      ) {
        return false;
      }
      const checkpoint = state.checkpoints.find((cp) => cp.id === checkpointId);
      if (!checkpoint) {
        return false;
      }

      const applied = buildFilesFromUnifiedPatch(
        state.files,
        state.fileOrder,
        checkpoint.gitPatch
      );
      if (applied.failedPaths.length > 0) {
        set({
          checkpointError: `Could not restore checkpoint #${checkpoint.checkpointIndex} cleanly for: ${applied.failedPaths.join(', ')}`,
        });
        return false;
      }

      const { patch: nextPatch, stats: nextStats } = buildDiffAndStatsFromRecord(
        applied.files,
        state.fileOrder
      );
      const nextRevision = state.patchRevision + 1;

      set({
        files: applied.files,
        currentPatch: nextPatch,
        diffStats: nextStats,
        patchRevision: nextRevision,
        checkpointError: null,
      });
      scheduler.schedule(nextPatch, nextRevision);
      for (const entry of applied.changedEntries) {
        telemetryBatcher.recordEditActivity(entry.path, entry.prev, entry.next);
      }
      return true;
    },

    clearCheckpointError(): void {
      set({ checkpointError: null });
    },

    clearExecutionError(): void {
      set({ executionError: null, executionErrorInfo: null });
    },

    dispose(): void {
      openSequence += 1;
      openAbortController?.abort();
      openAbortController = null;
      executionAbortController?.abort();
      executionAbortController = null;
      scheduler.reset(0);
      telemetryBatcher.dispose();
      set({
        workspaceStatus: 'idle',
        workspaceError: null,
        challenge: null,
        session: null,
        files: {},
        fileOrder: [],
        openTabs: [],
        activeFilePath: null,
        editorViewMode: 'code',
        currentPatch: '',
        diffStats: EMPTY_DIFF_STATS,
        patchRevision: 0,
        syncStatus: 'idle',
        syncError: null,
        executionPhase: 'idle',
        executionError: null,
        executionErrorInfo: null,
        lastExecution: null,
        executionHistory: [],
        lastSubmission: null,
        checkpoints: [],
        maxCheckpoints: MAX_SESSION_CHECKPOINTS,
        checkpointsLoading: false,
        checkpointSaving: false,
        checkpointError: null,
      });
    },
  }));

  return store;
}

let defaultStoreSingleton: WorkspaceStoreApi | null = null;

export function getDefaultWorkspaceStore(): WorkspaceStoreApi {
  if (!defaultStoreSingleton) {
    const config = loadWebConfig();
    const apiClient = createDefaultApiClient(config);
    defaultStoreSingleton = createWorkspaceStore({ apiClient, config });
  }
  return defaultStoreSingleton;
}
