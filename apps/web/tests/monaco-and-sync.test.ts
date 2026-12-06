import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectMonacoLanguage,
  MonacoModelManager,
  type IMonacoApi,
  type IMonacoEditor,
  type IMonacoTextModel,
} from '../src/lib/monaco-model-manager';
import {
  PatchSyncScheduler,
  type PatchSyncSnapshot,
} from '../src/lib/patch-sync-scheduler';

function createFakeMonaco(): {
  monaco: IMonacoApi;
  models: Map<string, IMonacoTextModel & { disposed: boolean; triggerEdit: (next: string) => void }>;
  createEditor: () => IMonacoEditor & {
    getCurrentModel: () => IMonacoTextModel | null;
    isReadOnly: () => boolean;
  };
} {
  const models = new Map<
    string,
    IMonacoTextModel & { disposed: boolean; triggerEdit: (next: string) => void }
  >();

  const monaco: IMonacoApi = {
    Uri: {
      parse: (value: string) => ({ toString: () => value }),
    },
    editor: {
      getModel(uri) {
        return models.get(uri.toString()) ?? null;
      },
      createModel(value, language, uri) {
        const key = uri.toString();
        let currentValue = value;
        let currentLang = language ?? 'plaintext';
        const listeners = new Set<() => void>();
        const model = {
          uri,
          disposed: false,
          getValue: () => currentValue,
          setValue: (next: string) => {
            currentValue = next;
            listeners.forEach((fn) => fn());
          },
          getLanguageId: () => currentLang,
          onDidChangeContent: (cb: () => void) => {
            listeners.add(cb);
            return {
              dispose: () => {
                listeners.delete(cb);
              },
            };
          },
          triggerEdit: (next: string) => {
            currentValue = next;
            listeners.forEach((fn) => fn());
          },
          dispose: () => {
            model.disposed = true;
            listeners.clear();
            models.delete(key);
          },
        };
        models.set(key, model);
        return model;
      },
      setModelLanguage(model, languageId) {
        const existing = models.get(model.uri.toString());
        if (existing) {
          (existing as unknown as { getLanguageId: () => string }).getLanguageId = () => languageId;
        }
      },
    },
  };

  function createEditor() {
    let activeModel: IMonacoTextModel | null = null;
    let viewState: unknown = { cursorLine: 1 };
    let readOnly = false;
    return {
      getModel: () => activeModel,
      setModel: (model: IMonacoTextModel | null) => {
        activeModel = model;
      },
      saveViewState: () => viewState,
      restoreViewState: (state: unknown) => {
        viewState = state;
      },
      updateOptions: (opts: { readOnly?: boolean }) => {
        if (opts.readOnly !== undefined) {
          readOnly = opts.readOnly;
        }
      },
      getCurrentModel: () => activeModel,
      isReadOnly: () => readOnly,
    };
  }

  return { monaco, models, createEditor };
}

describe('detectMonacoLanguage & MonacoModelManager', () => {
  it('detects languages from extensions and supports custom overrides', () => {
    expect(detectMonacoLanguage('src/order_service.py')).toBe('python');
    expect(detectMonacoLanguage('src/worker.cpp')).toBe('cpp');
    expect(detectMonacoLanguage('apps/api/src/index.ts')).toBe('typescript');
    expect(detectMonacoLanguage('pyproject.toml')).toBe('ini');
    expect(detectMonacoLanguage('unknown.xyz')).toBe('plaintext');
    expect(detectMonacoLanguage('schema.prisma', { '.prisma': 'prisma' })).toBe('prisma');
  });

  it('creates original/modified models, preserves viewState across file switches, suppresses programmatic edits, and disposes cleanly', () => {
    const fake = createFakeMonaco();
    const editor = fake.createEditor();
    const manager = new MonacoModelManager(fake.monaco);

    manager.syncWorkspaceFiles([
      {
        path: 'src/a.py',
        originalContent: 'a = 1',
        content: 'a = 2',
        readOnly: false,
      },
      {
        path: 'pyproject.toml',
        originalContent: '[project]',
        content: '[project]',
        readOnly: true,
      },
    ]);

    expect(fake.models.size).toBe(4); // 2 modified + 2 original models
    const changes: Array<{ path: string; value: string }> = [];
    manager.bindContentChange((filePath, value) => {
      changes.push({ path: filePath, value });
    });

    manager.activateFile(editor, 'src/a.py');
    expect(editor.getCurrentModel()?.getValue()).toBe('a = 2');
    expect(editor.isReadOnly()).toBe(false);

    // Simulate user edit on src/a.py
    fake.models.get('file:///workspace/src/a.py')?.triggerEdit('a = 3');
    expect(changes).toEqual([{ path: 'src/a.py', value: 'a = 3' }]);

    // Programmatic sync must NOT emit user edit callback
    manager.syncWorkspaceFiles([
      {
        path: 'src/a.py',
        originalContent: 'a = 1',
        content: 'a = 99',
        readOnly: false,
      },
      {
        path: 'pyproject.toml',
        originalContent: '[project]',
        content: '[project]',
        readOnly: true,
      },
    ]);
    expect(changes).toHaveLength(1);

    // Switch to readOnly file
    editor.restoreViewState({ cursorLine: 42 });
    manager.activateFile(editor, 'pyproject.toml');
    expect(editor.isReadOnly()).toBe(true);

    // Switch back to src/a.py and confirm saved viewState restored
    manager.activateFile(editor, 'src/a.py');
    expect(editor.saveViewState()).toEqual({ cursorLine: 42 });

    // Remove stale model when workspace changes
    manager.syncWorkspaceFiles([
      {
        path: 'src/only.py',
        originalContent: 'x = 0',
        content: 'x = 0',
        readOnly: false,
      },
    ]);
    expect(fake.models.has('file:///workspace/src/a.py')).toBe(false);

    manager.dispose();
    expect(fake.models.size).toBe(0);
  });
});

describe('PatchSyncScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces rapid edits and coalesces them into a single sync call', async () => {
    const synced: string[] = [];
    const states: PatchSyncSnapshot[] = [];
    const scheduler = new PatchSyncScheduler({
      debounceMs: 300,
      maxPatchBytes: 1024,
      syncFn: async (patch) => {
        synced.push(patch);
      },
      onStateChange: (s) => states.push(s),
    });

    scheduler.schedule('p1', 1);
    scheduler.schedule('p2', 2);
    scheduler.schedule('p3', 3);

    expect(synced).toEqual([]);
    await vi.advanceTimersByTimeAsync(299);
    expect(synced).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(synced).toEqual(['p3']);
    expect(states[states.length - 1]).toMatchObject({ status: 'synced', syncedRevision: 3 });
  });

  it('ignores stale in-flight responses and rejects oversized patches locally', async () => {
    let resolveRev1!: () => void;
    let resolveRev2!: () => void;
    const signals: AbortSignal[] = [];

    const syncFn = vi.fn((patch: string, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
        if (patch === 'rev1') resolveRev1 = resolve;
        else resolveRev2 = resolve;
      });
    });

    const snapshots: PatchSyncSnapshot[] = [];
    const scheduler = new PatchSyncScheduler({
      debounceMs: 100,
      maxPatchBytes: 10,
      syncFn,
      onStateChange: (s) => snapshots.push(s),
    });

    // Oversized patch fails immediately without calling syncFn
    scheduler.schedule('0123456789X', 1);
    expect(syncFn).not.toHaveBeenCalled();
    expect(snapshots[snapshots.length - 1].status).toBe('error');

    // Start rev1
    scheduler.schedule('rev1', 2);
    await vi.advanceTimersByTimeAsync(100);
    expect(syncFn).toHaveBeenCalledTimes(1);

    // Supersede with rev2 while rev1 is in flight
    scheduler.schedule('rev2', 3);
    await vi.advanceTimersByTimeAsync(100);
    expect(signals[0].aborted).toBe(true);
    expect(syncFn).toHaveBeenCalledTimes(2);

    resolveRev2();
    await Promise.resolve();
    resolveRev1();
    await Promise.resolve();

    expect(snapshots[snapshots.length - 1]).toMatchObject({
      status: 'synced',
      syncedRevision: 3,
    });
  });

  it('flushes immediately via flushNow() and cancels cleanly on dispose', async () => {
    const synced: string[] = [];
    const scheduler = new PatchSyncScheduler({
      debounceMs: 500,
      maxPatchBytes: 1024,
      syncFn: async (patch) => {
        synced.push(patch);
      },
      onStateChange: () => {},
    });

    scheduler.schedule('immediate-patch', 1);
    await scheduler.flushNow();
    expect(synced).toEqual(['immediate-patch']);

    scheduler.schedule('cancelled-patch', 2);
    scheduler.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(synced).toEqual(['immediate-patch']);
  });
});
