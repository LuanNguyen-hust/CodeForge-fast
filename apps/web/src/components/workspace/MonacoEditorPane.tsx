'use client';

import { useEffect, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { loadCodeForgeMonaco } from '../../lib/monaco-loader';
import {
  MonacoModelManager,
  type IMonacoApi,
  type IMonacoDisposable,
  type IMonacoEditor,
  type IMonacoTextModel,
} from '../../lib/monaco-model-manager';
import {
  CODEFORGE_DARK_THEME_NAME,
  CODEFORGE_DIFF_EDITOR_OPTIONS,
  CODEFORGE_EDITOR_OPTIONS,
  CODEFORGE_LIGHT_THEME_NAME,
} from '../../lib/monaco-theme';
import type { CodeForgeTheme } from '../../hooks/use-theme';
import type { WorkspaceFileBuffer } from '../../store/workspace-store';

export interface MonacoPasteEventLike {
  range: {
    startLineNumber: number;
    endLineNumber: number;
    startColumn: number;
    endColumn: number;
  };
}

export interface MonacoStandaloneEditorLike extends IMonacoEditor {
  onDidChangeCursorPosition(
    listener: (e: { position: { lineNumber: number; column: number } }) => void
  ): IMonacoDisposable;
  onDidPaste?: (
    listener: (e: MonacoPasteEventLike) => void
  ) => IMonacoDisposable;
  addCommand(keybinding: number, handler: () => void): string | null;
  dispose(): void;
}

export interface MonacoDiffEditorLike {
  setModel(
    model: { original: IMonacoTextModel; modified: IMonacoTextModel } | null
  ): void;
  dispose(): void;
}

export interface MonacoRuntimeApi extends IMonacoApi {
  KeyMod: { CtrlCmd: number };
  KeyCode: { Enter: number; KeyB: number };
  editor: IMonacoApi['editor'] & {
    setTheme(themeName: string): void;
    create(
      domElement: HTMLElement,
      options?: Monaco.editor.IStandaloneEditorConstructionOptions
    ): MonacoStandaloneEditorLike;
    createDiffEditor(
      domElement: HTMLElement,
      options?: Monaco.editor.IDiffEditorConstructionOptions
    ): MonacoDiffEditorLike;
  };
}

export interface MonacoEditorPaneProps {
  files: Record<string, WorkspaceFileBuffer>;
  fileOrder: readonly string[];
  activeFilePath: string | null;
  editorViewMode: 'code' | 'diff';
  diffSelectedPath: string | null;
  canEdit: boolean;
  theme: CodeForgeTheme;
  onSelectDiffPath: (path: string) => void;
  onUpdateFileContent: (path: string, content: string) => void;
  onEditorPaste?: (path: string, pastedChars: number) => void;
  onCursorChange: (line: number, column: number) => void;
  onRunShortcut: () => void;
  onToggleSidebarShortcut: () => void;
  loadMonaco?: () => Promise<MonacoRuntimeApi>;
}

const defaultLoadMonaco = (): Promise<MonacoRuntimeApi> =>
  loadCodeForgeMonaco() as unknown as Promise<MonacoRuntimeApi>;

export function MonacoEditorPane({
  files,
  fileOrder,
  activeFilePath,
  editorViewMode,
  diffSelectedPath,
  canEdit,
  theme,
  onSelectDiffPath,
  onUpdateFileContent,
  onEditorPaste,
  onCursorChange,
  onRunShortcut,
  onToggleSidebarShortcut,
  loadMonaco = defaultLoadMonaco,
}: MonacoEditorPaneProps) {
  const codeHostRef = useRef<HTMLDivElement | null>(null);
  const diffHostRef = useRef<HTMLDivElement | null>(null);

  const monacoRef = useRef<MonacoRuntimeApi | null>(null);
  const managerRef = useRef<MonacoModelManager | null>(null);
  const contentListenerRef = useRef<IMonacoDisposable | null>(null);
  const codeEditorRef = useRef<MonacoStandaloneEditorLike | null>(null);
  const diffEditorRef = useRef<MonacoDiffEditorLike | null>(null);

  const onUpdateRef = useRef(onUpdateFileContent);
  onUpdateRef.current = onUpdateFileContent;
  const onPasteRef = useRef(onEditorPaste);
  onPasteRef.current = onEditorPaste;
  const activeFilePathRef = useRef(activeFilePath);
  activeFilePathRef.current = activeFilePath;
  const onCursorRef = useRef(onCursorChange);
  onCursorRef.current = onCursorChange;
  const onRunRef = useRef(onRunShortcut);
  onRunRef.current = onRunShortcut;
  const onToggleSidebarRef = useRef(onToggleSidebarShortcut);
  onToggleSidebarRef.current = onToggleSidebarShortcut;
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const [monacoReady, setMonacoReady] = useState(false);
  const [monacoLoadError, setMonacoLoadError] = useState<string | null>(null);

  // 1. Load Monaco runtime & initialize MonacoModelManager once.
  useEffect(() => {
    let cancelled = false;

    loadMonaco()
      .then((monaco) => {
        if (cancelled) return;
        monacoRef.current = monaco;
        const manager = new MonacoModelManager(monaco);
        managerRef.current = manager;
        contentListenerRef.current = manager.bindContentChange((filePath, value) => {
          onUpdateRef.current(filePath, value);
        });
        setMonacoReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setMonacoLoadError(
          err instanceof Error ? err.message : 'Failed to initialize Monaco Editor'
        );
      });

    return () => {
      cancelled = true;
      setMonacoReady(false);
      if (codeEditorRef.current) {
        codeEditorRef.current.setModel(null);
        codeEditorRef.current.dispose();
        codeEditorRef.current = null;
      }
      if (diffEditorRef.current) {
        diffEditorRef.current.setModel(null);
        diffEditorRef.current.dispose();
        diffEditorRef.current = null;
      }
      contentListenerRef.current?.dispose();
      contentListenerRef.current = null;
      managerRef.current?.dispose();
      managerRef.current = null;
      monacoRef.current = null;
    };
  }, [loadMonaco]);

  // 2. Sync workspace file buffers into Monaco models cleanly.
  useEffect(() => {
    const manager = managerRef.current;
    if (!monacoReady || !manager) return;

    const incomingSet = new Set(fileOrder);
    if (codeEditorRef.current) {
      const currentModel = codeEditorRef.current.getModel();
      if (currentModel && activeFilePath && !incomingSet.has(activeFilePath)) {
        codeEditorRef.current.setModel(null);
      }
    }

    manager.syncWorkspaceFiles(
      fileOrder.map((path) => {
        const file = files[path];
        return {
          path: file.path,
          originalContent: file.originalContent,
          content: file.content,
          readOnly: file.readOnly || !canEdit,
        };
      })
    );
  }, [monacoReady, files, fileOrder, canEdit, activeFilePath]);

  // 3. Apply active Design System Monaco theme.
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monacoReady || !monaco) return;
    monaco.editor.setTheme(
      theme === 'light' ? CODEFORGE_LIGHT_THEME_NAME : CODEFORGE_DARK_THEME_NAME
    );
  }, [monacoReady, theme]);

  const activeFileReadOnly = activeFilePath ? (files[activeFilePath]?.readOnly ?? false) : false;

  // 4. Mount and manage Standalone Code Editor when in 'code' mode.
  useEffect(() => {
    const monaco = monacoRef.current;
    const manager = managerRef.current;
    if (!monacoReady || !monaco || !manager) return;

    if (editorViewMode !== 'code' || !activeFilePath || !codeHostRef.current) {
      if (codeEditorRef.current) {
        manager.saveActiveViewState(codeEditorRef.current);
        codeEditorRef.current.setModel(null);
        codeEditorRef.current.dispose();
        codeEditorRef.current = null;
      }
      return;
    }

    let editor = codeEditorRef.current;
    let cursorDisposable: IMonacoDisposable | null = null;
    let isFreshMount = false;

    if (!editor) {
      isFreshMount = true;
      const monacoTheme =
        themeRef.current === 'light'
          ? CODEFORGE_LIGHT_THEME_NAME
          : CODEFORGE_DARK_THEME_NAME;
      editor = monaco.editor.create(codeHostRef.current, {
        ...CODEFORGE_EDITOR_OPTIONS,
        theme: monacoTheme,
      });
      codeEditorRef.current = editor;
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
        onRunRef.current();
      });
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB, () => {
        onToggleSidebarRef.current();
      });
    }

    cursorDisposable = editor.onDidChangeCursorPosition((e) => {
      onCursorRef.current(e.position.lineNumber, e.position.column);
    });

    const pasteDisposable =
      editor.onDidPaste?.((e) => {
        const targetPath = activeFilePathRef.current;
        if (!targetPath || !onPasteRef.current) return;
        const model = editor.getModel();
        let pastedChars = 0;
        if (model?.getValueInRange) {
          pastedChars = model.getValueInRange(e.range).length;
        } else {
          const lineSpan = Math.max(0, e.range.endLineNumber - e.range.startLineNumber);
          const colSpan = Math.max(0, e.range.endColumn - e.range.startColumn);
          pastedChars = lineSpan > 0 ? lineSpan * 20 + colSpan : colSpan;
        }
        if (pastedChars > 0) {
          onPasteRef.current(targetPath, pastedChars);
        }
      }) ?? null;

    if (isFreshMount || editor.getModel() !== manager.getModifiedModel(activeFilePath)) {
      manager.activateFile(editor, activeFilePath);
      const pos = editor.getPosition?.();
      onCursorRef.current(pos?.lineNumber ?? 1, pos?.column ?? 1);
    }

    editor.updateOptions({
      readOnly: activeFileReadOnly || !canEdit,
    });

    return () => {
      cursorDisposable?.dispose();
      pasteDisposable?.dispose();
    };
  }, [monacoReady, editorViewMode, activeFilePath, activeFileReadOnly, canEdit]);

  const effectiveDiffPath =
    diffSelectedPath && files[diffSelectedPath]
      ? diffSelectedPath
      : activeFilePath && files[activeFilePath]
        ? activeFilePath
        : fileOrder[0] ?? null;

  const diffTarget = effectiveDiffPath ? files[effectiveDiffPath] ?? null : null;
  const diffHasChanges = Boolean(diffTarget && diffTarget.isDirty);

  // 5. Mount and manage Side-by-Side DiffEditor when in 'diff' mode.
  useEffect(() => {
    const monaco = monacoRef.current;
    const manager = managerRef.current;

    const cleanupDiffEditor = () => {
      if (diffEditorRef.current) {
        diffEditorRef.current.setModel(null);
        diffEditorRef.current.dispose();
        diffEditorRef.current = null;
      }
    };

    if (
      !monacoReady ||
      !monaco ||
      !manager ||
      editorViewMode !== 'diff' ||
      !diffHasChanges ||
      !effectiveDiffPath ||
      !diffHostRef.current
    ) {
      cleanupDiffEditor();
      return;
    }

    const originalModel = manager.getOriginalModel(effectiveDiffPath);
    const modifiedModel = manager.getModifiedModel(effectiveDiffPath);
    if (!originalModel || !modifiedModel) {
      cleanupDiffEditor();
      return;
    }

    const monacoTheme =
      themeRef.current === 'light'
        ? CODEFORGE_LIGHT_THEME_NAME
        : CODEFORGE_DARK_THEME_NAME;
    monaco.editor.setTheme(monacoTheme);
    const diffEditor = monaco.editor.createDiffEditor(
      diffHostRef.current,
      CODEFORGE_DIFF_EDITOR_OPTIONS
    );
    diffEditorRef.current = diffEditor;
    diffEditor.setModel({
      original: originalModel,
      modified: modifiedModel,
    });

    return () => {
      cleanupDiffEditor();
    };
  }, [monacoReady, editorViewMode, diffHasChanges, effectiveDiffPath]);

  if (monacoLoadError) {
    return (
      <div className="editor-empty" role="alert">
        <span>Unable to load code editor: {monacoLoadError}</span>
      </div>
    );
  }

  if (editorViewMode === 'code') {
    if (!activeFilePath) {
      return (
        <div className="editor-empty">
          <span>No file open. Select a file from the File Explorer.</span>
        </div>
      );
    }

    return (
      <div className="code-pane">
        <div
          ref={codeHostRef}
          className="monaco-host"
          data-testid="monaco-code-host"
        />
      </div>
    );
  }

  return (
    <div className="diff-pane">
      <div className="diff-pane-bar">
        <div className="diff-pane-meta">
          <span>Side-by-Side Diff</span>
          <span className="mono-subtle">Baseline (HEAD) → Working Copy</span>
        </div>
        <div className="diff-pane-controls">
          <label className="sr-only" htmlFor="diff-file-select">
            Select modified file
          </label>
          <select
            id="diff-file-select"
            className="select-input select-compact"
            value={effectiveDiffPath ?? ''}
            onChange={(e) => onSelectDiffPath(e.target.value)}
          >
            {fileOrder.map((path) => {
              const file = files[path];
              const mark = file?.isDirty ? ' ●' : '';
              return (
                <option key={path} value={path}>
                  {path}
                  {mark}
                </option>
              );
            })}
          </select>
        </div>
      </div>

      {!diffHasChanges ? (
        <div className="diff-empty">
          <p>
            No modifications in this file yet. Edit a source file in Code view to
            inspect side-by-side changes.
          </p>
        </div>
      ) : (
        <div
          ref={diffHostRef}
          className="monaco-host"
          data-testid="monaco-diff-host"
        />
      )}
    </div>
  );
}
