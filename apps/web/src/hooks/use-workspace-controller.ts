'use client';

import { useEffect, useMemo } from 'react';
import { useStore } from 'zustand';
import {
  selectActiveFile,
  selectCanEdit,
  selectCanRun,
  selectCanSubmit,
  selectDiffStats,
  selectDirtyFiles,
  selectFileTree,
} from '../store/selectors';
import {
  getDefaultWorkspaceStore,
  type WorkspaceStoreApi,
  type WorkspaceStoreState,
} from '../store/workspace-store';

export function useWorkspaceStore<T>(
  selector: (state: WorkspaceStoreState) => T,
  store: WorkspaceStoreApi = getDefaultWorkspaceStore()
): T {
  return useStore(store, selector);
}

export function useWorkspaceController(
  store: WorkspaceStoreApi = getDefaultWorkspaceStore()
) {
  const state = useStore(store);

  useEffect(() => {
    return () => {
      store.getState().dispose();
    };
  }, [store]);

  const fileTree = useMemo(() => selectFileTree(state), [state.files, state.fileOrder]);
  const activeFile = useMemo(
    () => selectActiveFile(state),
    [state.files, state.activeFilePath]
  );
  const dirtyFiles = useMemo(() => selectDirtyFiles(state), [state.files, state.fileOrder]);
  const diffStats = useMemo(() => selectDiffStats(state), [state.files, state.fileOrder]);

  const actions = useMemo(
    () => ({
      openChallengeWorkspace: state.openChallengeWorkspace,
      selectFile: state.selectFile,
      closeTab: state.closeTab,
      setEditorViewMode: state.setEditorViewMode,
      updateFileContent: state.updateFileContent,
      recordEditorPaste: state.recordEditorPaste,
      recordLifecycleState: state.recordLifecycleState,
      flushTelemetry: state.flushTelemetry,
      revertFile: state.revertFile,
      revertAllFiles: state.revertAllFiles,
      flushPatchSync: state.flushPatchSync,
      runCode: state.runCode,
      submitSolution: state.submitSolution,
      saveCheckpoint: state.saveCheckpoint,
      restoreCheckpoint: state.restoreCheckpoint,
      clearCheckpointError: state.clearCheckpointError,
      clearExecutionError: state.clearExecutionError,
    }),
    [
      state.openChallengeWorkspace,
      state.selectFile,
      state.closeTab,
      state.setEditorViewMode,
      state.updateFileContent,
      state.recordEditorPaste,
      state.recordLifecycleState,
      state.flushTelemetry,
      state.revertFile,
      state.revertAllFiles,
      state.flushPatchSync,
      state.runCode,
      state.submitSolution,
      state.saveCheckpoint,
      state.restoreCheckpoint,
      state.clearCheckpointError,
      state.clearExecutionError,
    ]
  );

  return {
    state,
    fileTree,
    activeFile,
    dirtyFiles,
    diffStats,
    canEdit: selectCanEdit(state),
    canRun: selectCanRun(state),
    canSubmit: selectCanSubmit(state),
    actions,
  };
}
