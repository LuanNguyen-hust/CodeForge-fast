export interface IMonacoUri {
  toString(): string;
}

export interface IMonacoDisposable {
  dispose(): void;
}

export interface IMonacoTextModel {
  readonly uri: IMonacoUri;
  getValue(): string;
  setValue(newValue: string): void;
  getValueInRange?: (range: {
    startLineNumber: number;
    endLineNumber: number;
    startColumn: number;
    endColumn: number;
  }) => string;
  getLanguageId(): string;
  onDidChangeContent(listener: () => void): IMonacoDisposable;
  dispose(): void;
}

export interface IMonacoEditor {
  getModel(): IMonacoTextModel | null;
  setModel(model: IMonacoTextModel | null): void;
  getPosition?: () => { lineNumber: number; column: number } | null;
  saveViewState(): unknown;
  restoreViewState(state: unknown): void;
  updateOptions(options: { readOnly?: boolean }): void;
}

export interface IMonacoApi {
  Uri: {
    parse(value: string): IMonacoUri;
  };
  editor: {
    getModel(uri: IMonacoUri): IMonacoTextModel | null;
    createModel(
      value: string,
      language: string | undefined,
      uri: IMonacoUri
    ): IMonacoTextModel;
    setModelLanguage(model: IMonacoTextModel, languageId: string): void;
  };
}

export interface WorkspaceModelFileInput {
  path: string;
  originalContent: string;
  content: string;
  readOnly: boolean;
}

const DEFAULT_EXTENSION_TO_LANGUAGE: Readonly<Record<string, string>> = {
  '.py': 'python',
  '.pyw': 'python',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hh': 'cpp',
  '.hxx': 'cpp',
  '.h': 'cpp',
  '.c': 'c',
  '.json': 'json',
  '.toml': 'ini',
  '.ini': 'ini',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.md': 'markdown',
  '.sh': 'shell',
  '.sql': 'sql',
};

export function detectMonacoLanguage(
  filePath: string,
  customExtensions?: Readonly<Record<string, string>>
): string {
  const lower = filePath.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1) {
    return 'plaintext';
  }
  const ext = lower.slice(dotIdx);
  if (customExtensions && ext in customExtensions) {
    return customExtensions[ext];
  }
  return DEFAULT_EXTENSION_TO_LANGUAGE[ext] ?? 'plaintext';
}

export class MonacoModelManager {
  private readonly monaco: IMonacoApi;
  private readonly customExtensions?: Readonly<Record<string, string>>;
  private readonly modifiedModels = new Map<string, IMonacoTextModel>();
  private readonly originalModels = new Map<string, IMonacoTextModel>();
  private readonly listeners = new Map<string, IMonacoDisposable>();
  private readonly viewStates = new Map<string, unknown>();
  private readonly readOnlyByPath = new Map<string, boolean>();
  private activePath: string | null = null;
  private suppressChangeEvents = false;
  private onChangeCallback: ((filePath: string, value: string) => void) | null = null;

  constructor(
    monaco: IMonacoApi,
    customExtensions?: Readonly<Record<string, string>>
  ) {
    this.monaco = monaco;
    this.customExtensions = customExtensions;
  }

  syncWorkspaceFiles(files: readonly WorkspaceModelFileInput[]): void {
    const incomingPaths = new Set(files.map((f) => f.path));

    // Dispose models no longer present in the workspace.
    for (const existingPath of Array.from(this.modifiedModels.keys())) {
      if (!incomingPaths.has(existingPath)) {
        this.disposeFileModels(existingPath);
      }
    }

    for (const file of files) {
      const language = detectMonacoLanguage(file.path, this.customExtensions);
      this.readOnlyByPath.set(file.path, file.readOnly);

      const originalModel = this.getOrCreateModel(
        `file:///workspace-original/${file.path}`,
        file.originalContent,
        language
      );
      this.originalModels.set(file.path, originalModel);
      this.setModelValueSilently(originalModel, file.originalContent);

      const isNewModified = !this.modifiedModels.has(file.path);
      const modifiedModel = this.getOrCreateModel(
        `file:///workspace/${file.path}`,
        file.content,
        language
      );
      this.modifiedModels.set(file.path, modifiedModel);
      this.setModelValueSilently(modifiedModel, file.content);

      if (isNewModified && this.onChangeCallback) {
        this.attachListener(file.path, modifiedModel);
      }
    }
  }

  bindContentChange(onChange: (filePath: string, value: string) => void): IMonacoDisposable {
    this.clearListeners();
    this.onChangeCallback = onChange;

    for (const [filePath, model] of this.modifiedModels.entries()) {
      this.attachListener(filePath, model);
    }

    return {
      dispose: () => {
        this.clearListeners();
        this.onChangeCallback = null;
      },
    };
  }

  activateFile(editor: IMonacoEditor, filePath: string): boolean {
    const model = this.modifiedModels.get(filePath);
    if (!model) {
      return false;
    }

    if (this.activePath && this.activePath !== filePath && editor.getModel()) {
      this.viewStates.set(this.activePath, editor.saveViewState());
    }

    editor.setModel(model);
    if (this.viewStates.has(filePath)) {
      editor.restoreViewState(this.viewStates.get(filePath));
    }
    editor.updateOptions({
      readOnly: this.readOnlyByPath.get(filePath) ?? false,
    });
    this.activePath = filePath;
    return true;
  }

  saveActiveViewState(editor: IMonacoEditor): void {
    if (this.activePath && editor.getModel()) {
      this.viewStates.set(this.activePath, editor.saveViewState());
    }
  }

  hasFile(filePath: string): boolean {
    return this.modifiedModels.has(filePath);
  }

  getModifiedModel(filePath: string): IMonacoTextModel | null {
    return this.modifiedModels.get(filePath) ?? null;
  }

  getOriginalModel(filePath: string): IMonacoTextModel | null {
    return this.originalModels.get(filePath) ?? null;
  }

  dispose(): void {
    this.clearListeners();
    for (const filePath of Array.from(this.modifiedModels.keys())) {
      this.disposeFileModels(filePath);
    }
    this.viewStates.clear();
    this.readOnlyByPath.clear();
    this.activePath = null;
    this.onChangeCallback = null;
  }

  private getOrCreateModel(
    uriString: string,
    initialValue: string,
    language: string
  ): IMonacoTextModel {
    const uri = this.monaco.Uri.parse(uriString);
    const existing = this.monaco.editor.getModel(uri);
    if (existing) {
      if (existing.getLanguageId() !== language) {
        this.monaco.editor.setModelLanguage(existing, language);
      }
      return existing;
    }
    return this.monaco.editor.createModel(initialValue, language, uri);
  }

  private setModelValueSilently(model: IMonacoTextModel, nextValue: string): void {
    if (model.getValue() === nextValue) {
      return;
    }
    this.suppressChangeEvents = true;
    try {
      model.setValue(nextValue);
    } finally {
      this.suppressChangeEvents = false;
    }
  }

  private attachListener(filePath: string, model: IMonacoTextModel): void {
    this.listeners.get(filePath)?.dispose();
    const disposable = model.onDidChangeContent(() => {
      if (this.suppressChangeEvents || !this.onChangeCallback) {
        return;
      }
      this.onChangeCallback(filePath, model.getValue());
    });
    this.listeners.set(filePath, disposable);
  }

  private clearListeners(): void {
    for (const disposable of this.listeners.values()) {
      disposable.dispose();
    }
    this.listeners.clear();
  }

  private disposeFileModels(filePath: string): void {
    this.listeners.get(filePath)?.dispose();
    this.listeners.delete(filePath);

    this.modifiedModels.get(filePath)?.dispose();
    this.modifiedModels.delete(filePath);

    this.originalModels.get(filePath)?.dispose();
    this.originalModels.delete(filePath);

    this.viewStates.delete(filePath);
    this.readOnlyByPath.delete(filePath);

    if (this.activePath === filePath) {
      this.activePath = null;
    }
  }
}
