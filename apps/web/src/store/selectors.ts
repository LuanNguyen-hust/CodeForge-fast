import { buildFileTree, type FileTreeNode } from '../lib/file-tree';
import { computeDiffStats, type DiffStats } from '../lib/unified-diff';
import type { WorkspaceFileBuffer, WorkspaceStoreState } from './workspace-store';

const fileTreeCache = new WeakMap<
  Record<string, WorkspaceFileBuffer>,
  { fileOrder: string[]; tree: FileTreeNode[] }
>();
const dirtyFilesCache = new WeakMap<
  Record<string, WorkspaceFileBuffer>,
  { fileOrder: string[]; dirty: WorkspaceFileBuffer[] }
>();

export function selectFileTree(state: WorkspaceStoreState): FileTreeNode[] {
  const cached = fileTreeCache.get(state.files);
  if (cached && cached.fileOrder === state.fileOrder) {
    return cached.tree;
  }
  const tree = buildFileTree(
    state.fileOrder.map((path) => {
      const file = state.files[path];
      return {
        path: file.path,
        readOnly: file.readOnly,
        isDirty: file.isDirty,
      };
    })
  );
  fileTreeCache.set(state.files, { fileOrder: state.fileOrder, tree });
  return tree;
}

export function selectActiveFile(state: WorkspaceStoreState): WorkspaceFileBuffer | null {
  if (!state.activeFilePath) {
    return null;
  }
  return state.files[state.activeFilePath] ?? null;
}

export function selectDirtyFiles(state: WorkspaceStoreState): WorkspaceFileBuffer[] {
  const cached = dirtyFilesCache.get(state.files);
  if (cached && cached.fileOrder === state.fileOrder) {
    return cached.dirty;
  }
  const dirty = state.fileOrder
    .map((path) => state.files[path])
    .filter((file): file is WorkspaceFileBuffer => Boolean(file && file.isDirty));
  dirtyFilesCache.set(state.files, { fileOrder: state.fileOrder, dirty });
  return dirty;
}

export function selectDiffStats(state: WorkspaceStoreState): DiffStats {
  if (state.diffStats) {
    return state.diffStats;
  }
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
  return (
    state.workspaceStatus === 'ready' &&
    state.session?.status === 'ACTIVE' &&
    state.executionPhase !== 'submitting'
  );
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
