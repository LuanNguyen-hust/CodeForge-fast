'use client';

import { useState } from 'react';
import { formatFileLanguage } from '../../lib/formatters';
import type { CodeForgeTheme } from '../../hooks/use-theme';
import type { WorkspaceFileBuffer } from '../../store/workspace-store';
import { MonacoEditorPane, type MonacoRuntimeApi } from './MonacoEditorPane';

export interface EditorStageProps {
  files: Record<string, WorkspaceFileBuffer>;
  fileOrder: readonly string[];
  openTabs: readonly string[];
  activeFilePath: string | null;
  activeFile: WorkspaceFileBuffer | null;
  editorViewMode: 'code' | 'diff';
  diffSelectedPath: string | null;
  canEdit: boolean;
  isSubmitted: boolean;
  theme: CodeForgeTheme;
  onSelectFile: (path: string) => void;
  onCloseTab: (path: string) => void;
  onSelectDiffPath: (path: string) => void;
  onUpdateFileContent: (path: string, content: string) => void;
  onEditorPaste?: (path: string, pastedChars: number) => void;
  onRunShortcut: () => void;
  onToggleSidebarShortcut: () => void;
  loadMonaco?: () => Promise<MonacoRuntimeApi>;
}

export function EditorStage({
  files,
  fileOrder,
  openTabs,
  activeFilePath,
  activeFile,
  editorViewMode,
  diffSelectedPath,
  canEdit,
  isSubmitted,
  theme,
  onSelectFile,
  onCloseTab,
  onSelectDiffPath,
  onUpdateFileContent,
  onEditorPaste,
  onRunShortcut,
  onToggleSidebarShortcut,
  loadMonaco,
}: EditorStageProps) {
  const [cursor, setCursor] = useState({ line: 1, column: 1 });

  const showReadOnlyBanner = isSubmitted || Boolean(activeFile?.readOnly);
  const readOnlyMessage = isSubmitted
    ? 'Session submitted — workspace is locked in read-only review mode.'
    : activeFile?.readOnly
      ? `${activeFile.path} is protected by challenge policy (banned_paths) and cannot be edited.`
      : '';

  const breadcrumbPath =
    editorViewMode === 'diff'
      ? diffSelectedPath ?? activeFilePath
      : activeFilePath;

  return (
    <section className="editor-stage" aria-label="Code editor">
      <div className="editor-tabbar">
        <div className="tabs-scroll" role="tablist">
          {openTabs.map((path) => {
            const file = files[path];
            if (!file) return null;
            const fileName = path.split('/').pop() ?? path;
            const isActive = path === activeFilePath;
            return (
              <div
                key={path}
                className={`editor-tab ${isActive ? 'active' : ''}`}
                role="tab"
                aria-selected={isActive}
              >
                <button
                  type="button"
                  className="tab-select-btn"
                  onClick={() => onSelectFile(path)}
                >
                  {file.readOnly && (
                    <span className="lock-mini" title="Read-only">
                      🔒
                    </span>
                  )}
                  <span>{fileName}</span>
                  {file.isDirty && <span className="dirty-dot" title="Modified" />}
                </button>
                <button
                  type="button"
                  className="tab-close"
                  aria-label={`Close ${fileName}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(path);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
        <div className="editor-breadcrumb-wrap">
          <span className="breadcrumb">
            {breadcrumbPath ? breadcrumbPath.split('/').join(' / ') : 'No file open'}
          </span>
        </div>
      </div>

      {showReadOnlyBanner && (
        <div className="readonly-banner" role="note">
          <span className="lock-icon" aria-hidden="true">
            🔒
          </span>
          <span>{readOnlyMessage}</span>
        </div>
      )}

      <MonacoEditorPane
        files={files}
        fileOrder={fileOrder}
        activeFilePath={activeFilePath}
        editorViewMode={editorViewMode}
        diffSelectedPath={diffSelectedPath}
        canEdit={canEdit}
        theme={theme}
        onSelectDiffPath={onSelectDiffPath}
        onUpdateFileContent={onUpdateFileContent}
        onEditorPaste={onEditorPaste}
        onCursorChange={(line, column) => setCursor({ line, column })}
        onRunShortcut={onRunShortcut}
        onToggleSidebarShortcut={onToggleSidebarShortcut}
        loadMonaco={loadMonaco}
      />

      <div className="editor-statusbar">
        <div className="status-left">
          <span>
            Ln {cursor.line}, Col {cursor.column}
          </span>
          <span className="sep">·</span>
          <span>{formatFileLanguage(breadcrumbPath)}</span>
          <span className="sep">·</span>
          <span>UTF-8</span>
        </div>
        <div className="status-right">
          <span>Ctrl/Cmd+Enter: Run · Ctrl/Cmd+B: Sidebar</span>
        </div>
      </div>
    </section>
  );
}
