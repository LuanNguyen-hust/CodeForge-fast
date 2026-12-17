'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ExecutionStatus, type SessionMode } from '@codeforge/shared-types';
import { useTheme } from '../../hooks/use-theme';
import { useWorkspaceController } from '../../hooks/use-workspace-controller';
import { getChallengePresentation } from '../../lib/challenge-metadata';
import type { ExecutionLogEntry, WorkspaceStoreApi } from '../../store/workspace-store';
import { CheckpointsPopover } from './CheckpointsPopover';
import { CoachPlaceholderSlot } from './CoachPlaceholderSlot';
import { ConsoleDrawer, type ConsoleTab } from './ConsoleDrawer';
import { EditorStage } from './EditorStage';
import { FileExplorerSidebar } from './FileExplorerSidebar';
import type { MonacoRuntimeApi } from './MonacoEditorPane';
import { SubmitConfirmationModal } from './SubmitConfirmationModal';
import { WorkspaceHeader } from './WorkspaceHeader';
import { WorkspaceSkeleton } from './WorkspaceSkeleton';

const INACTIVITY_IDLE_MS = 120_000;

export interface WorkspaceShellProps {
  slug: string;
  initialMode?: SessionMode;
  initialSessionId?: string;
  store?: WorkspaceStoreApi;
  loadMonaco?: () => Promise<MonacoRuntimeApi>;
}

export function WorkspaceShell({
  slug,
  initialMode = 'B2C_TRAIN',
  initialSessionId,
  store,
  loadMonaco,
}: WorkspaceShellProps) {
  const { theme } = useTheme();
  const {
    state,
    fileTree,
    activeFile,
    dirtyFiles,
    diffStats,
    canEdit,
    canRun,
    canSubmit,
    actions,
  } = useWorkspaceController(store);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(260);
  const [consoleHeight, setConsoleHeight] = useState(245);
  const [consoleCollapsed, setConsoleCollapsed] = useState(false);
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>('output');
  const [coachSlotOpen, setCoachSlotOpen] = useState(false);
  const [checkpointsOpen, setCheckpointsOpen] = useState(false);
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [submitCheckpointId, setSubmitCheckpointId] = useState<string | null>(null);
  const [diffSelectedPath, setDiffSelectedPath] = useState<string | null>(null);
  const [inspectedHistoryId, setInspectedHistoryId] = useState<string | null>(null);
  const [dismissedSyncRevision, setDismissedSyncRevision] = useState<number | null>(null);
  const [dismissedWorkspaceWarning, setDismissedWorkspaceWarning] = useState(false);
  const [oaSecondsRemaining, setOaSecondsRemaining] = useState<number | null>(null);
  const oaAutoSubmittedRef = useRef<string | null>(null);
  const [attemptRequest, setAttemptRequest] = useState<{
    nonce: number;
    mode?: SessionMode;
    existingSessionId?: string;
    seedPatch?: string;
    preserveOpenTabs?: string[];
    preserveActiveFilePath?: string | null;
  }>(() => ({
    nonce: 0,
    existingSessionId: initialSessionId,
  }));
  const prevNavRef = useRef({ slug, initialSessionId });

  useEffect(() => {
    if (
      prevNavRef.current.slug !== slug ||
      prevNavRef.current.initialSessionId !== initialSessionId
    ) {
      prevNavRef.current = { slug, initialSessionId };
      setDismissedWorkspaceWarning(false);
      setAttemptRequest((prev) => ({
        nonce: prev.nonce + 1,
        existingSessionId: initialSessionId,
      }));
    }
  }, [slug, initialSessionId]);

  const sidebarResizingRef = useRef(false);
  const consoleResizingRef = useRef(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const [draggingSidebar, setDraggingSidebar] = useState(false);
  const [draggingConsole, setDraggingConsole] = useState(false);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  // Open/hydrate workspace on mount or when slug / attempt changes.
  useEffect(() => {
    void actions.openChallengeWorkspace({
      challengeSlug: slug,
      mode: attemptRequest.mode ?? initialMode,
      existingSessionId: attemptRequest.existingSessionId,
      seedPatch: attemptRequest.seedPatch,
      preserveOpenTabs: attemptRequest.preserveOpenTabs,
      preserveActiveFilePath: attemptRequest.preserveActiveFilePath,
    });
  }, [actions, slug, initialMode, attemptRequest]);

  // Sync created sessionId into browser URL cleanly for refresh resilience.
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      state.workspaceStatus !== 'ready' ||
      state.challenge?.slug !== slug ||
      !state.session?.id
    ) {
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.set('mode', state.session.mode);
    url.searchParams.set('sessionId', state.session.id);
    window.history.replaceState(null, '', url.toString());
  }, [state.workspaceStatus, state.challenge?.slug, slug, state.session?.id, state.session?.mode]);

  // Keep diffSelectedPath aligned when opening a file or resetting.
  useEffect(() => {
    if (state.activeFilePath) {
      setDiffSelectedPath((prev) =>
        prev && state.files[prev] ? prev : state.activeFilePath
      );
    }
  }, [state.activeFilePath, state.files]);

  // Reset inspected history item and auto-focus relevant console tab when a new execution arrives.
  const latestHistoryEntry = state.executionHistory[0] ?? null;
  const latestHistoryId = latestHistoryEntry?.id ?? null;
  useEffect(() => {
    setInspectedHistoryId(null);
    if (state.lastExecution) {
      setConsoleCollapsed(false);
      if (latestHistoryEntry?.mode === 'HIDDEN_SUBMIT') {
        setConsoleTab('result');
      } else {
        setConsoleTab(
          state.lastExecution.status === ExecutionStatus.AST_VIOLATION ? 'ast' : 'output'
        );
      }
    }
  }, [latestHistoryId, latestHistoryEntry?.mode, state.lastExecution]);

  // If resuming an already-submitted session directly via URL, surface Result tab without layout shift.
  useEffect(() => {
    if (
      state.workspaceStatus === 'ready' &&
      state.session &&
      state.session.status !== 'ACTIVE' &&
      !latestHistoryEntry
    ) {
      setConsoleCollapsed(false);
      setConsoleTab('result');
    }
  }, [state.workspaceStatus, state.session, latestHistoryEntry]);

  // Re-open sync warning banner whenever a new patch revision enters error state, and auto-expand console.
  useEffect(() => {
    if (state.syncStatus !== 'error') {
      setDismissedSyncRevision(null);
    } else {
      setConsoleCollapsed(false);
    }
  }, [state.syncStatus, state.patchRevision]);

  // Warn user before leaving tab with unsynced local modifications.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hasUnsynced =
      state.workspaceStatus === 'ready' &&
      state.session?.status === 'ACTIVE' &&
      (state.syncStatus === 'pending' ||
        state.syncStatus === 'syncing' ||
        state.syncStatus === 'error');
    if (!hasUnsynced) return;

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [state.workspaceStatus, state.session?.status, state.syncStatus]);

  // Manage B2B OA countdown timer using authoritative server deadline & wall-clock sync.
  useEffect(() => {
    if (
      state.workspaceStatus !== 'ready' ||
      !state.challenge ||
      !state.session ||
      state.session.mode !== 'B2B_OA'
    ) {
      setOaSecondsRemaining(null);
      return;
    }

    const totalSeconds = getChallengePresentation(state.challenge).estimatedMinutes * 60;
    const serverNowMs = state.session.serverNow ? Date.parse(state.session.serverNow) : Number.NaN;
    const clockOffsetMs = Number.isNaN(serverNowMs) ? 0 : serverNowMs - Date.now();
    const expiresMs = state.session.expiresAt
      ? Date.parse(state.session.expiresAt)
      : Date.parse(state.session.startedAt) + totalSeconds * 1000;

    const computeRemaining = () => {
      if (Number.isNaN(expiresMs)) return totalSeconds;
      return Math.max(0, Math.ceil((expiresMs - (Date.now() + clockOffsetMs)) / 1000));
    };

    const sessionId = state.session.id;
    const updateAndEnforce = () => {
      const rem = computeRemaining();
      setOaSecondsRemaining(rem);
      if (
        rem === 0 &&
        state.session?.status === 'ACTIVE' &&
        state.executionPhase === 'idle' &&
        oaAutoSubmittedRef.current !== sessionId
      ) {
        oaAutoSubmittedRef.current = sessionId;
        setSubmitModalOpen(false);
        setConsoleCollapsed(false);
        void actions.submitSolution();
      }
      return rem;
    };

    const initialRem = updateAndEnforce();
    if (state.session.status !== 'ACTIVE' || initialRem === 0) {
      return;
    }

    const timer = window.setInterval(() => {
      const rem = updateAndEnforce();
      if (rem === 0) {
        window.clearInterval(timer);
      }
    }, 1000);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        updateAndEnforce();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [actions, state.workspaceStatus, state.challenge, state.session, state.executionPhase]);

  // Instrument browser lifecycle (visibilitychange, pagehide) and 120s inactivity detector.
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      state.workspaceStatus !== 'ready' ||
      state.session?.status !== 'ACTIVE'
    ) {
      return;
    }

    let isIdle = false;
    let idleTimer: number | null = null;

    const resetIdleTimer = () => {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
      }
      idleTimer = window.setTimeout(() => {
        idleTimer = null;
        if (!isIdle && document.visibilityState !== 'hidden') {
          isIdle = true;
          actions.recordLifecycleState('IDLE', 'inactivity');
        }
      }, INACTIVITY_IDLE_MS);
    };

    const handleUserActivity = () => {
      if (isIdle) {
        isIdle = false;
        actions.recordLifecycleState('RESUMED', 'activity');
      }
      resetIdleTimer();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (idleTimer !== null) {
          window.clearTimeout(idleTimer);
          idleTimer = null;
        }
        actions.recordLifecycleState('HIDDEN', 'visibilitychange');
      } else {
        isIdle = false;
        actions.recordLifecycleState('RESUMED', 'visibilitychange');
        resetIdleTimer();
      }
    };

    const handlePageHide = () => {
      void actions.flushTelemetry(true);
    };

    resetIdleTimer();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pointerdown', handleUserActivity, { passive: true });
    window.addEventListener('keydown', handleUserActivity, { passive: true });

    return () => {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
        idleTimer = null;
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pointerdown', handleUserActivity);
      window.removeEventListener('keydown', handleUserActivity);
    };
  }, [actions, state.workspaceStatus, state.session?.status, state.session?.id]);

  const handleRunTests = useCallback(() => {
    if (!canRun) return;
    setConsoleCollapsed(false);
    void actions.runCode();
  }, [actions, canRun]);

  const handleToggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => !prev);
  }, []);

  // Global keyboard shortcuts (Ctrl/Cmd+Enter, Ctrl/Cmd+B, Esc).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (submitModalOpen) {
        if (e.key === 'Escape') {
          setSubmitModalOpen(false);
          setSubmitCheckpointId(null);
        }
        return;
      }
      if (checkpointsOpen && e.key === 'Escape') {
        setCheckpointsOpen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        handleRunTests();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        handleToggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [checkpointsOpen, handleRunTests, handleToggleSidebar, submitModalOpen]);

  // Sidebar & console drag resizing.
  const startSidebarResize = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      resizeCleanupRef.current?.();
      sidebarResizingRef.current = true;
      setDraggingSidebar(true);
      const startX = e.clientX;
      const startW = sidebarWidth;

      const onMove = (ev: MouseEvent) => {
        if (!sidebarResizingRef.current) return;
        const nextW = Math.min(440, Math.max(190, startW + (ev.clientX - startX)));
        setSidebarWidth(nextW);
      };
      const cleanupResize = () => {
        sidebarResizingRef.current = false;
        setDraggingSidebar(false);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', cleanupResize);
        if (resizeCleanupRef.current === cleanupResize) {
          resizeCleanupRef.current = null;
        }
      };
      resizeCleanupRef.current = cleanupResize;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', cleanupResize);
    },
    [sidebarWidth]
  );

  const startConsoleResize = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      resizeCleanupRef.current?.();
      consoleResizingRef.current = true;
      setDraggingConsole(true);
      const startY = e.clientY;
      const startH = consoleCollapsed ? 36 : consoleHeight;

      const onMove = (ev: MouseEvent) => {
        if (!consoleResizingRef.current) return;
        setConsoleCollapsed(false);
        const maxH = typeof window !== 'undefined' ? window.innerHeight * 0.6 : 500;
        const nextH = Math.min(maxH, Math.max(110, startH - (ev.clientY - startY)));
        setConsoleHeight(nextH);
      };
      const cleanupResize = () => {
        consoleResizingRef.current = false;
        setDraggingConsole(false);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', cleanupResize);
        if (resizeCleanupRef.current === cleanupResize) {
          resizeCleanupRef.current = null;
        }
      };
      resizeCleanupRef.current = cleanupResize;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', cleanupResize);
    },
    [consoleCollapsed, consoleHeight]
  );

  const handleSelectFile = useCallback(
    (filePath: string) => {
      actions.selectFile(filePath);
      setDiffSelectedPath(filePath);
    },
    [actions]
  );

  const handleSetEditorViewMode = useCallback(
    (mode: 'code' | 'diff') => {
      if (mode === 'diff') {
        const firstDirty = dirtyFiles[0]?.path ?? state.activeFilePath;
        if (!diffSelectedPath || !state.files[diffSelectedPath]?.isDirty) {
          setDiffSelectedPath(firstDirty ?? null);
        }
      }
      actions.setEditorViewMode(mode);
    },
    [actions, diffSelectedPath, dirtyFiles, state.activeFilePath, state.files]
  );

  const clearSessionIdFromUrl = useCallback(() => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('sessionId');
      window.history.replaceState(null, '', url.toString());
    }
  }, []);

  const handleContinueEditingNewAttempt = useCallback(() => {
    setSubmitModalOpen(false);
    clearSessionIdFromUrl();
    setConsoleTab('output');
    setAttemptRequest((prev) => ({
      nonce: prev.nonce + 1,
      mode: 'B2C_TRAIN',
      seedPatch: state.currentPatch,
      preserveOpenTabs: state.openTabs,
      preserveActiveFilePath: state.activeFilePath,
    }));
  }, [clearSessionIdFromUrl, state.activeFilePath, state.currentPatch, state.openTabs]);

  const handleResetToBaseline = useCallback(() => {
    setSubmitModalOpen(false);
    clearSessionIdFromUrl();
    setConsoleTab('output');
    setAttemptRequest((prev) => ({
      nonce: prev.nonce + 1,
      mode: 'B2C_TRAIN',
    }));
  }, [clearSessionIdFromUrl]);

  const handleConfirmSubmit = useCallback(
    (checkpointId?: string | null) => {
      setSubmitModalOpen(false);
      setSubmitCheckpointId(null);
      setConsoleCollapsed(false);
      void actions.submitSolution(checkpointId ?? undefined);
    },
    [actions]
  );

  const handleSelectHistoryEntry = useCallback((entry: ExecutionLogEntry) => {
    setInspectedHistoryId(entry.id);
    setConsoleCollapsed(false);
    setConsoleTab(
      entry.response.status === ExecutionStatus.AST_VIOLATION ? 'ast' : 'output'
    );
  }, []);

  const inspectedEntry = inspectedHistoryId
    ? state.executionHistory.find((e) => e.id === inspectedHistoryId) ?? null
    : null;
  const displayedExecution = inspectedEntry?.response ?? state.lastExecution;
  const isSubmitted = Boolean(state.session && state.session.status !== 'ACTIVE');

  return (
    <div className="workspace-view">
      <WorkspaceHeader
        challenge={state.challenge}
        slug={slug}
        session={state.session}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={handleToggleSidebar}
        oaSecondsRemaining={oaSecondsRemaining}
        syncStatus={state.syncStatus}
        diffStats={diffStats}
        editorViewMode={state.editorViewMode}
        onSetEditorViewMode={handleSetEditorViewMode}
        executionPhase={state.executionPhase}
        canRun={canRun}
        canSubmit={canSubmit}
        onRunTests={handleRunTests}
        onOpenSubmitModal={() => {
          if (canSubmit) {
            setCheckpointsOpen(false);
            setSubmitCheckpointId(null);
            setSubmitModalOpen(true);
          }
        }}
        coachSlotOpen={coachSlotOpen}
        onToggleCoachSlot={() => setCoachSlotOpen((prev) => !prev)}
        checkpointCount={state.checkpoints.length}
        maxCheckpoints={state.maxCheckpoints}
        checkpointsOpen={checkpointsOpen}
        onToggleCheckpoints={() => setCheckpointsOpen((prev) => !prev)}
      />

      <CheckpointsPopover
        open={checkpointsOpen && state.workspaceStatus === 'ready'}
        checkpoints={state.checkpoints}
        maxCheckpoints={state.maxCheckpoints}
        checkpointsLoading={state.checkpointsLoading}
        checkpointSaving={state.checkpointSaving}
        checkpointError={state.checkpointError}
        files={state.files}
        fileOrder={state.fileOrder}
        canEdit={canEdit}
        canSubmit={canSubmit}
        isSubmitted={isSubmitted}
        executionPhase={state.executionPhase}
        onClose={() => setCheckpointsOpen(false)}
        onSaveCheckpoint={actions.saveCheckpoint}
        onRestoreCheckpoint={actions.restoreCheckpoint}
        onSelectForSubmit={(checkpointId) => {
          setCheckpointsOpen(false);
          setSubmitCheckpointId(checkpointId);
          setSubmitModalOpen(true);
        }}
        onClearError={actions.clearCheckpointError}
      />

      {state.workspaceStatus === 'error' ? (
        <div className="workspace-error-wrap">
          <div className="workspace-error-card" role="alert">
            <div className="alert-banner alert-danger" style={{ marginBottom: 0 }}>
              <div className="alert-content">
                <strong>Unable to Open Workspace</strong>
                <span>{state.workspaceError ?? 'An unexpected error occurred.'}</span>
              </div>
            </div>
            <div className="workspace-error-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleResetToBaseline}
              >
                Start Fresh Session
              </button>
              <Link href="/" className="btn btn-secondary">
                ← Back to Catalog
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <>
          {(state.workspaceStatus === 'idle' || state.workspaceStatus === 'loading') && (
            <WorkspaceSkeleton />
          )}

          {state.workspaceStatus === 'ready' &&
            state.workspaceError &&
            !dismissedWorkspaceWarning && (
              <div className="alert-banner alert-warning" role="alert" style={{ margin: '8px 12px 0' }}>
                <div className="alert-content">
                  <strong>Workspace Notice</strong>
                  <span>{state.workspaceError}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-xs btn-neutral"
                  onClick={() => setDismissedWorkspaceWarning(true)}
                >
                  Dismiss
                </button>
              </div>
            )}

          <div className="ide-body">
            <FileExplorerSidebar
              visible={sidebarOpen}
              width={sidebarWidth}
              challenge={state.challenge}
              fileTree={fileTree}
              activeFilePath={state.activeFilePath}
              activeFile={activeFile}
              diffStats={diffStats}
              canEdit={canEdit}
              onSelectFile={handleSelectFile}
              onRevertFile={actions.revertFile}
              onRevertAllFiles={actions.revertAllFiles}
            />

            {sidebarOpen && (
              <div
                className={`resizer-v ${draggingSidebar ? 'dragging' : ''}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize sidebar"
                onMouseDown={startSidebarResize}
              />
            )}

            <div className="ide-center">
              <EditorStage
                files={state.files}
                fileOrder={state.fileOrder}
                openTabs={state.openTabs}
                activeFilePath={state.activeFilePath}
                activeFile={activeFile}
                editorViewMode={state.editorViewMode}
                diffSelectedPath={diffSelectedPath}
                canEdit={canEdit}
                isSubmitted={isSubmitted}
                theme={theme}
                onSelectFile={handleSelectFile}
                onCloseTab={actions.closeTab}
                onSelectDiffPath={setDiffSelectedPath}
                onUpdateFileContent={actions.updateFileContent}
                onEditorPaste={actions.recordEditorPaste}
                onRunShortcut={handleRunTests}
                onToggleSidebarShortcut={handleToggleSidebar}
                loadMonaco={loadMonaco}
              />

              <div
                className={`resizer-h ${draggingConsole ? 'dragging' : ''}`}
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize console"
                onMouseDown={startConsoleResize}
              />

              <ConsoleDrawer
                height={consoleHeight}
                collapsed={consoleCollapsed}
                activeTab={consoleTab}
                onSelectTab={(tab) => {
                  setConsoleCollapsed(false);
                  setConsoleTab(tab);
                }}
                onToggleCollapse={() => setConsoleCollapsed((c) => !c)}
                session={state.session}
                lastSubmission={state.lastSubmission}
                lastExecution={state.lastExecution}
                diffStats={diffStats}
                displayedExecution={displayedExecution}
                activeHistoryId={inspectedEntry?.id ?? latestHistoryId}
                executionHistory={state.executionHistory}
                onSelectHistoryEntry={handleSelectHistoryEntry}
                executionErrorInfo={state.executionErrorInfo}
                onDismissExecutionError={actions.clearExecutionError}
                syncStatus={state.syncStatus}
                syncError={state.syncError}
                showSyncWarning={dismissedSyncRevision !== state.patchRevision}
                onDismissSyncWarning={() => setDismissedSyncRevision(state.patchRevision)}
                onRetrySync={() => {
                  void actions.flushPatchSync().catch(() => undefined);
                }}
                onContinueEditingNewAttempt={handleContinueEditingNewAttempt}
                onResetToBaseline={handleResetToBaseline}
              />
            </div>

            <CoachPlaceholderSlot
              open={coachSlotOpen}
              onClose={() => setCoachSlotOpen(false)}
            />
          </div>
        </>
      )}

      <SubmitConfirmationModal
        open={submitModalOpen}
        diffStats={diffStats}
        dirtyFiles={dirtyFiles}
        checkpoints={state.checkpoints}
        selectedCheckpointId={submitCheckpointId}
        onSelectCheckpointId={setSubmitCheckpointId}
        onCancel={() => {
          setSubmitModalOpen(false);
          setSubmitCheckpointId(null);
        }}
        onConfirm={handleConfirmSubmit}
      />
    </div>
  );
}
