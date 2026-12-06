'use client';

import { Fragment, useState, type ReactNode } from 'react';
import type { ChallengeSummary } from '@codeforge/shared-types';
import { getChallengePresentation } from '../../lib/challenge-metadata';
import type { FileTreeNode } from '../../lib/file-tree';
import type { DiffStats } from '../../lib/unified-diff';
import type { WorkspaceFileBuffer } from '../../store/workspace-store';

export interface FileExplorerSidebarProps {
  visible: boolean;
  width: number;
  challenge: ChallengeSummary | null;
  fileTree: FileTreeNode[];
  activeFilePath: string | null;
  activeFile: WorkspaceFileBuffer | null;
  diffStats: DiffStats;
  canEdit: boolean;
  onSelectFile: (path: string) => void;
  onRevertFile: (path: string) => void;
  onRevertAllFiles: () => void;
}

function renderTreeGuides(
  depth: number,
  ancestorContinues: readonly boolean[],
  isLast: boolean
): ReactNode {
  if (depth === 0) return null;
  return (
    <span className="tree-guides" aria-hidden="true">
      {ancestorContinues.map((continues, idx) => (
        <span
          key={idx}
          className={`tree-guide ${continues ? '' : 'guide-empty'}`}
        />
      ))}
      <span
        className={`tree-guide guide-branch ${isLast ? 'guide-last' : ''}`}
      />
    </span>
  );
}

export function FileExplorerSidebar({
  visible,
  width,
  challenge,
  fileTree,
  activeFilePath,
  activeFile,
  diffStats,
  canEdit,
  onSelectFile,
  onRevertFile,
  onRevertAllFiles,
}: FileExplorerSidebarProps) {
  const [sidebarTab, setSidebarTab] = useState<'files' | 'brief'>('files');
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());

  if (!visible) {
    return null;
  }

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const renderNodes = (
    nodes: readonly FileTreeNode[],
    depth: number,
    ancestorContinues: readonly boolean[]
  ): ReactNode[] => {
    const elements: ReactNode[] = [];

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const isLast = i === nodes.length - 1;
      const needsRootBreak =
        depth === 0 && i > 0 && (nodes[i - 1].kind === 'dir' || node.kind === 'dir');

      if (node.kind === 'dir') {
        const collapsed = collapsedDirs.has(node.path);
        const nextAncestors = depth === 0 ? [] : [...ancestorContinues, !isLast];
        elements.push(
          <Fragment key={node.path}>
            {needsRootBreak && <div className="tree-root-break" role="separator" />}
            <button
              type="button"
              className="tree-row tree-dir"
              role="treeitem"
              aria-expanded={!collapsed}
              data-depth={depth}
              onClick={() => toggleDir(node.path)}
            >
              <span className="tree-row-left">
                {renderTreeGuides(depth, ancestorContinues, isLast)}
                <span className="tree-item-content">
                  <span className="tree-caret">{collapsed ? '▸' : '▾'}</span>
                  <span className="tree-name">{node.name}/</span>
                </span>
              </span>
              <span className="tree-badges">
                {node.isDirty && (
                  <span className="dirty-dot" title="Contains unsaved changes" />
                )}
              </span>
            </button>
            {!collapsed && renderNodes(node.children, depth + 1, nextAncestors)}
          </Fragment>
        );
      } else {
        const isActive = node.path === activeFilePath;
        elements.push(
          <Fragment key={node.path}>
            {needsRootBreak && <div className="tree-root-break" role="separator" />}
            <button
              type="button"
              className={`tree-row ${isActive ? 'active' : ''}`}
              role="treeitem"
              aria-selected={isActive}
              data-depth={depth}
              onClick={() => onSelectFile(node.path)}
            >
              <span className="tree-row-left">
                {renderTreeGuides(depth, ancestorContinues, isLast)}
                <span className="tree-item-content">
                  {depth === 0 && (
                    <span className="tree-file-spacer" aria-hidden="true" />
                  )}
                  <span className="tree-name">{node.name}</span>
                </span>
              </span>
              <span className="tree-badges">
                {node.readOnly && (
                  <span className="lock-mini" title="Read-only file">
                    🔒
                  </span>
                )}
                {node.isDirty && <span className="dirty-dot" title="Modified" />}
              </span>
            </button>
          </Fragment>
        );
      }
    }

    return elements;
  };

  const presentation = challenge ? getChallengePresentation(challenge) : null;
  const activeDirty = Boolean(activeFile?.isDirty);

  return (
    <aside className="ide-sidebar" style={{ width: `${width}px` }}>
      <div className="sidebar-tabs" role="tablist">
        <button
          type="button"
          className={`panel-tab ${sidebarTab === 'files' ? 'active' : ''}`}
          role="tab"
          aria-selected={sidebarTab === 'files'}
          onClick={() => setSidebarTab('files')}
        >
          Files{' '}
          {diffStats.modifiedFileCount > 0 && (
            <span className="dirty-pill">{diffStats.modifiedFileCount}</span>
          )}
        </button>
        <button
          type="button"
          className={`panel-tab ${sidebarTab === 'brief' ? 'active' : ''}`}
          role="tab"
          aria-selected={sidebarTab === 'brief'}
          onClick={() => setSidebarTab('brief')}
        >
          Brief
        </button>
      </div>

      {sidebarTab === 'files' ? (
        <div className="sidebar-panel">
          <div className="file-tree" role="tree" aria-label="Repository files">
            {fileTree.length > 0 ? (
              renderNodes(fileTree, 0, [])
            ) : (
              <p className="muted" style={{ padding: '12px' }}>
                No repository files loaded.
              </p>
            )}
          </div>
          <div className="sidebar-footer">
            <div className="diff-stat-row">
              {diffStats.modifiedFileCount > 0 ? (
                <span className="mono-subtle">
                  <span className="stat-add">+{diffStats.linesAdded}</span>{' '}
                  <span className="stat-del">-{diffStats.linesRemoved}</span> ·{' '}
                  {diffStats.modifiedFileCount} file
                  {diffStats.modifiedFileCount > 1 ? 's' : ''}
                </span>
              ) : (
                <span className="mono-subtle">No local changes</span>
              )}
            </div>
            <div className="sidebar-footer-actions">
              <button
                type="button"
                className="btn btn-xs btn-neutral"
                disabled={!canEdit || !activeDirty}
                onClick={() => activeFile && onRevertFile(activeFile.path)}
              >
                Revert File
              </button>
              <button
                type="button"
                className="btn btn-xs btn-danger"
                disabled={!canEdit || diffStats.modifiedFileCount === 0}
                onClick={onRevertAllFiles}
              >
                Revert All
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="sidebar-panel brief-panel">
          {challenge && presentation ? (
            <>
              <h2 className="brief-title">{challenge.title}</h2>
              <p className="brief-text">{presentation.summary}</p>

              <h3 className="brief-heading">Observed Symptoms</h3>
              <ul className="brief-list">
                {presentation.observedSymptoms.map((symptom, idx) => (
                  <li key={idx}>{symptom}</li>
                ))}
              </ul>

              <h3 className="brief-heading">Constraints</h3>
              <ul className="brief-list">
                {presentation.constraints.map((constraint, idx) => (
                  <li key={idx}>{constraint}</li>
                ))}
              </ul>

              <h3 className="brief-heading">Protected Paths</h3>
              <div className="chip-wrap">
                {challenge.bannedPaths.length > 0 ? (
                  challenge.bannedPaths.map((p) => (
                    <span key={p} className="code-chip">
                      🔒 {p}
                    </span>
                  ))
                ) : (
                  <span className="muted">None</span>
                )}
              </div>
            </>
          ) : (
            <p className="muted">Challenge brief unavailable.</p>
          )}
        </div>
      )}
    </aside>
  );
}
