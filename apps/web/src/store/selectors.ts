import { buildFileTree, type FileTreeNode } from '../lib/file-tree';
import { computeDiffStats, type DiffStats } from '../lib/unified-diff';
import type { WorkspaceFileBuffer, WorkspaceStoreState } from './workspace-store';

export function selectFileTree(state: WorkspaceStoreState): FileTreeNode[] {
  return buildFileTree(
    state.fileOrder.map((path) => {
      const file = state.files[path];
      return {
        path: file.path,
        readOnly: file.readOnly,
        isDirty: file.isDirty,
      };
    })
  );
}

export function selectActiveFile(state: WorkspaceStoreState): WorkspaceFileBuffer | null {
  if (!state.activeFilePath) {
    return null;
  }
  return state.files[state.activeFilePath] ?? null;
}

export function selectDirtyFiles(state: WorkspaceStoreState): WorkspaceFileBuffer[] {
  return state.fileOrder
    .map((path) => state.files[path])
    .filter((file): file is WorkspaceFileBuffer => Boolean(file && file.isDirty));
}

export function selectDiffStats(state: WorkspaceStoreState): DiffStats {
  return computeDiffStats(
    state.fileOrder.map((path) => {
      const file = state.files[path];
      return {
        path: file.path,
        originalContent: file.originalContent,
        content: file.content,
      };
    })
  );
}

export function selectCanEdit(state: WorkspaceStoreState): boolean {
  return state.workspaceStatus === 'ready' && state.session?.status === 'ACTIVE';
}

export function selectCanRun(state: WorkspaceStoreState): boolean {
  return (
    state.workspaceStatus === 'ready' &&
    state.session?.status === 'ACTIVE' &&
    state.executionPhase === 'idle'
  );
}

export function selectCanSubmit(state: WorkspaceStoreState): boolean {
  return selectCanRun(state);
}
