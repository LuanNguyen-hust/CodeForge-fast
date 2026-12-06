'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ExecutionStatus, type SessionMode } from '@codeforge/shared-types';
import { useTheme } from '../../hooks/use-theme';
import { useWorkspaceController } from '../../hooks/use-workspace-controller';
import { getChallengePresentation } from '../../lib/challenge-metadata';
import type { ExecutionLogEntry, WorkspaceStoreApi } from '../../store/workspace-store';
import { CoachPlaceholderSlot } from './CoachPlaceholderSlot';
import { ConsoleDrawer, type ConsoleTab } from './ConsoleDrawer';
import { EditorStage } from './EditorStage';
import { FileExplorerSidebar } from './FileExplorerSidebar';
import type { MonacoRuntimeApi } from './MonacoEditorPane';
import { SubmitConfirmationModal } from './SubmitConfirmationModal';
import { WorkspaceHeader } from './WorkspaceHeader';
import { WorkspaceSkeleton } from './WorkspaceSkeleton';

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
  const [submitModalOpen, setSubmitModalOpen] = useState(false);
  const [diffSelectedPath, setDiffSelectedPath] = useState<string | null>(null);
  const [inspectedHistoryId, setInspectedHistoryId] = useState<string | null>(null);
  const [dismissedSyncRevision, setDismissedSyncRevision] = useState<number | null>(null);
  const [oaSecondsRemaining, setOaSecondsRemaining] = useState<number | null>(null);
  const [attemptRequest, setAttemptRequest] = useState<{
    nonce: number;
    existingSessionId?: string;
    seedPatch?: string;
    preserveOpenTabs?: string[];
    preserveActiveFilePath?: string | null;
  }>(() => ({
    nonce: 0,
    existingSessionId: initialSessionId,
  }));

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
      mode: initialMode,
      existingSessionId: attemptRequest.existingSessionId,
      seedPatch: attemptRequest.seedPatch,
      preserveOpenTabs: attemptRequest.preserveOpenTabs,
      preserveActiveFilePath: attemptRequest.preserveActiveFilePath,
    });
  }, [actions, slug, initialMode, attemptRequest]);

  // Sync created sessionId into browser URL cleanly for refresh resilience.
  useEffect(() => {
    if (typeof window === 'undefined' || !state.session?.id) return;
    const url = new URL(window.location.href);
    url.searchParams.set('mode', state.session.mode);
    url.searchParams.set('sessionId', state.session.id);
    window.history.replaceState(null, '', url.toString());
  }, [state.session?.id, state.session?.mode]);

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

  // Re-open sync warning banner whenever a new patch revision enters error state.
  useEffect(() => {
    if (state.syncStatus !== 'error') {
      setDismissedSyncRevision(null);
    }
  }, [state.syncStatus, state.patchRevision]);

  // Manage B2B OA countdown timer.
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
    const startedMs = Date.parse(state.session.startedAt);
    const computeRemaining = () => {
      if (Number.isNaN(startedMs)) return totalSeconds;
      const elapsedSec = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
      return Math.max(0, totalSeconds - elapsedSec);
    };

    setOaSecondsRemaining(computeRemaining());
    if (state.session.status !== 'ACTIVE') {
      return;
    }

    const timer = window.setInterval(() => {
      setOaSecondsRemaining((prev) => (prev === null ? computeRemaining() : Math.max(0, prev - 1)));
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [state.workspaceStatus, state.challenge, state.session]);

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
      if (e.key === 'Escape' && submitModalOpen) {
        setSubmitModalOpen(false);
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
  }, [handleRunTests, handleToggleSidebar, submitModalOpen]);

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
    }));
  }, [clearSessionIdFromUrl]);

  const handleConfirmSubmit = useCallback(() => {
    setSubmitModalOpen(false);
    setConsoleCollapsed(false);
    void actions.submitSolution();
  }, [actions]);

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
        onOpenSubmitModal={() => canSubmit && setSubmitModalOpen(true)}
        coachSlotOpen={coachSlotOpen}
        onToggleCoachSlot={() => setCoachSlotOpen((prev) => !prev)}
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
        onCancel={() => setSubmitModalOpen(false)}
        onConfirm={handleConfirmSubmit}
      />
    </div>
  );
}
