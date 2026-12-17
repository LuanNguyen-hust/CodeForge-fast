// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ExecutionStatus,
  type ChallengeDetail,
  type ExecutionResponse,
  type SessionSummary,
  type SubmitSolutionResponse,
} from '@codeforge/shared-types';
import type { MonacoRuntimeApi } from '../src/components/workspace/MonacoEditorPane';
import { WorkspaceShell } from '../src/components/workspace/WorkspaceShell';
import { ThemeProvider } from '../src/hooks/use-theme';
import { ApiClientError, type ICodeForgeApiClient } from '../src/lib/api-client';
import { loadWebConfig } from '../src/lib/config';
import type { IMonacoTextModel } from '../src/lib/monaco-model-manager';
import { createWorkspaceStore } from '../src/store/workspace-store';

function makeChallenge(): ChallengeDetail {
  return {
    id: 'ch-1',
    slug: 'py-order-leak',
    title: 'Fix Connection Pool Starvation in Order Service',
    difficulty: 'HARD',
    language: 'python',
    bannedPaths: ['hidden_tests/', 'pyproject.toml'],
    brief: {
      estimatedMinutes: 35,
      symptomPreview: 'API brief symptom preview for order leak.',
      summary: 'API brief summary for order leak.',
      observedSymptoms: ['API symptom: pool stalls at 5 leases.'],
      constraints: ['API constraint: keep pool size fixed at 5.'],
    },
    createdAt: '2026-12-06T00:00:00.000Z',
    files: [
      {
        path: 'pyproject.toml',
        content: '[project]\nname = "py-order-leak"\n',
        readOnly: true,
      },
      {
        path: 'src/__init__.py',
        content: '',
        readOnly: false,
      },
      {
        path: 'src/order_service.py',
        content: 'def process_order():\n    return False\n',
        readOnly: false,
      },
      {
        path: 'public_tests/test_order_flow.py',
        content: 'def test_single():\n    assert True\n',
        readOnly: false,
      },
    ],
  };
}

function makeSession(overrides?: Partial<SessionSummary>): SessionSummary {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    challengeId: 'ch-1',
    challengeSlug: 'py-order-leak',
    mode: 'B2C_TRAIN',
    oaAssessmentId: null,
    status: 'ACTIVE',
    lastFlushedSeqId: 0,
    startedAt: new Date().toISOString(),
    submittedAt: null,
    currentPatch: '',
    ...overrides,
  };
}

function makeExecution(overrides?: Partial<ExecutionResponse>): ExecutionResponse {
  return {
    status: ExecutionStatus.PASSED,
    exitCode: 0,
    stdout: '1 passed in 0.03s',
    stderr: '',
    outputTruncated: false,
    peakMemoryKb: 42356,
    cpuTimeUs: 1_108_712,
    passedCount: 1,
    failedCount: 0,
    astSummary: {
      modifiedFunctions: ['OrderService.process_order'],
      modifiedClasses: ['OrderService'],
      complexityDelta: 1,
      locDelta: 3,
      bannedViolations: [],
      sanitizedDiff: '--- a/src/order_service.py\n+++ b/src/order_service.py\n@@ -1 +1 @@\n+try:',
    },
    ...overrides,
  };
}

function createFakeMonacoRuntime() {
  const models = new Map<
    string,
    IMonacoTextModel & { triggerEdit: (next: string) => void }
  >();
  const setThemeCalls: string[] = [];
  const diffEditorEvents: string[] = [];
  const createdCodeEditors: Array<{
    getModel: () => IMonacoTextModel | null;
    isReadOnly: () => boolean;
    triggerCursor: (line: number, col: number) => void;
    triggerPaste: (text: string) => void;
    triggerCommand: (binding: number) => void;
  }> = [];

  const monaco: MonacoRuntimeApi = {
    KeyMod: { CtrlCmd: 2048 },
    KeyCode: { Enter: 3, KeyB: 32 },
    Uri: {
      parse: (value: string) => ({ toString: () => value }),
    },
    editor: {
      setTheme: (themeName: string) => {
        setThemeCalls.push(themeName);
      },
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
          getValue: () => currentValue,
          setValue: (next: string) => {
            currentValue = next;
            listeners.forEach((fn) => fn());
          },
          getValueInRange: () => currentValue,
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
          existing.getLanguageId = () => languageId;
        }
      },
      create() {
        let currentModel: IMonacoTextModel | null = null;
        let viewState: unknown = null;
        let readOnly = false;
        const cursorListeners = new Set<
          (e: { position: { lineNumber: number; column: number } }) => void
        >();
        const pasteListeners = new Set<
          (e: {
            range: {
              startLineNumber: number;
              endLineNumber: number;
              startColumn: number;
              endColumn: number;
            };
          }) => void
        >();
        const commands = new Map<number, () => void>();

        const editor = {
          getModel: () => currentModel,
          setModel: (model: IMonacoTextModel | null) => {
            currentModel = model;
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
          onDidChangeCursorPosition: (
            listener: (e: { position: { lineNumber: number; column: number } }) => void
          ) => {
            cursorListeners.add(listener);
            return {
              dispose: () => {
                cursorListeners.delete(listener);
              },
            };
          },
          onDidPaste: (
            listener: (e: {
              range: {
                startLineNumber: number;
                endLineNumber: number;
                startColumn: number;
                endColumn: number;
              };
            }) => void
          ) => {
            pasteListeners.add(listener);
            return {
              dispose: () => {
                pasteListeners.delete(listener);
              },
            };
          },
          addCommand: (keybinding: number, handler: () => void) => {
            commands.set(keybinding, handler);
            return `cmd-${keybinding}`;
          },
          dispose: () => {
            cursorListeners.clear();
            pasteListeners.clear();
            commands.clear();
          },
          isReadOnly: () => readOnly,
          triggerCursor: (lineNumber: number, column: number) => {
            cursorListeners.forEach((fn) => fn({ position: { lineNumber, column } }));
          },
          triggerPaste: (text: string) => {
            currentModel?.setValue(text);
            pasteListeners.forEach((fn) =>
              fn({
                range: {
                  startLineNumber: 1,
                  endLineNumber: 1,
                  startColumn: 1,
                  endColumn: text.length + 1,
                },
              })
            );
          },
          triggerCommand: (binding: number) => {
            commands.get(binding)?.();
          },
        };
        createdCodeEditors.push(editor);
        return editor;
      },
      createDiffEditor() {
        diffEditorEvents.push('create');
        return {
          setModel(model) {
            diffEditorEvents.push(model === null ? 'setModel:null' : 'setModel:pair');
          },
          dispose() {
            diffEditorEvents.push('dispose');
          },
        };
      },
    },
  };

  return {
    monaco,
    models,
    setThemeCalls,
    diffEditorEvents,
    createdCodeEditors,
    loadMonaco: async () => monaco,
  };
}

function makeMockApi(overrides?: Partial<ICodeForgeApiClient>): ICodeForgeApiClient {
  return {
    listChallenges: vi.fn(async () => [makeChallenge()]),
    getChallenge: vi.fn(async () => makeChallenge()),
    createSession: vi.fn(async (input) => makeSession({ mode: input.mode })),
    getSession: vi.fn(async (id) => makeSession({ id })),
    syncPatch: vi.fn(async (_id, patch) => ({
      saved: true,
      bytes: Buffer.byteLength(patch, 'utf8'),
    })),
    runPublicTests: vi.fn(async () => makeExecution()),
    submitSolution: vi.fn(async () => {
      const execution = makeExecution({ passedCount: 2 });
      return {
        submission: {
          id: 'sub-1',
          sessionId: '11111111-1111-4111-8111-111111111111',
          executionStatus: ExecutionStatus.PASSED,
          deterministicPass: true,
          publicTestsPassed: 1,
          hiddenTestsPassed: 1,
          peakMemoryKb: 42356,
          cpuTimeUs: 1_108_712,
          astDiffSummary: execution.astSummary!,
          createdAt: '2026-12-06T00:05:00.000Z',
        },
        execution,
      } satisfies SubmitSolutionResponse;
    }),
    ...overrides,
  };
}

describe('WorkspaceShell UI integration', () => {
  const config = loadWebConfig({
    NEXT_PUBLIC_API_BASE_URL: 'http://localhost:3001',
    NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS: '50',
    NEXT_PUBLIC_MAX_PATCH_BYTES: '65536',
    NEXT_PUBLIC_REQUEST_TIMEOUT_MS: '5000',
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
  });

  it('renders loading skeleton then workspace with tree depth guides, read-only guard, no ACTIVE pill, and clean diff disposal', async () => {
    let resolveChallenge!: (ch: ChallengeDetail) => void;
    const api = makeMockApi({
      getChallenge: vi.fn(
        () =>
          new Promise<ChallengeDetail>((resolve) => {
            resolveChallenge = resolve;
          })
      ),
    });
    const fakeMonaco = createFakeMonacoRuntime();
    const store = createWorkspaceStore({ apiClient: api, config });

    const { container } = render(
      <ThemeProvider>
        <WorkspaceShell
          slug="py-order-leak"
          initialMode="B2C_TRAIN"
          store={store}
          loadMonaco={fakeMonaco.loadMonaco}
        />
      </ThemeProvider>
    );

    expect(screen.getByLabelText('Loading workspace')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      resolveChallenge(makeChallenge());
    });

    await waitFor(() => {
      expect(screen.getByRole('tree', { name: 'Repository files' })).toBeInTheDocument();
    });

    // No redundant ACTIVE pill; no B2B OA timer in B2C_TRAIN mode
    expect(screen.queryByText('ACTIVE')).not.toBeInTheDocument();
    expect(screen.queryByTitle('B2B OA Remaining Time')).not.toBeInTheDocument();
    expect(screen.getByText('Synced · Baseline')).toBeInTheDocument();

    // Directory depth guides and root break divider exist
    expect(container.querySelector('.tree-root-break')).not.toBeNull();
    expect(container.querySelectorAll('.tree-guide').length).toBeGreaterThan(0);
    expect(container.querySelector('.tree-file-spacer')).not.toBeNull();

    // Opens first non-__init__.py src/ file
    expect(screen.getByText('src / order_service.py')).toBeInTheDocument();

    // Revert buttons disabled when clean
    expect(screen.getByRole('button', { name: 'Revert File' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Revert All' })).toBeDisabled();

    // Collapse directory updates aria-expanded
    const srcDirBtn = screen.getByRole('treeitem', { name: /src\//i });
    expect(srcDirBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(srcDirBtn);
    expect(srcDirBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(srcDirBtn);
    expect(srcDirBtn).toHaveAttribute('aria-expanded', 'true');

    // Selecting read-only banned_paths file shows banner & sets Monaco readOnly
    fireEvent.click(screen.getByRole('treeitem', { name: /pyproject\.toml/i }));
    await waitFor(() => {
      expect(screen.getByRole('note')).toHaveTextContent('banned_paths');
    });
    const lastEditor =
      fakeMonaco.createdCodeEditors[fakeMonaco.createdCodeEditors.length - 1];
    expect(lastEditor.isReadOnly()).toBe(true);

    // Switch back to writable file and edit via Monaco model
    fireEvent.click(screen.getByRole('treeitem', { name: /order_service\.py/i }));
    await waitFor(() => {
      expect(lastEditor.isReadOnly()).toBe(false);
    });

    act(() => {
      fakeMonaco.models
        .get('file:///workspace/src/order_service.py')
        ?.triggerEdit('def process_order():\n    return True\n');
    });

    await waitFor(() => {
      expect(screen.getByText(/1 file/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Revert File' })).toBeEnabled();
    });

    // Switch to Diff view -> mounts DiffEditor, then switch back -> setModel(null) BEFORE dispose()
    fireEvent.click(screen.getByRole('button', { name: /Diff/i }));
    await waitFor(() => {
      expect(screen.getByTestId('monaco-diff-host')).toBeInTheDocument();
    });
    expect(fakeMonaco.diffEditorEvents).toEqual(['create', 'setModel:pair']);

    // Selecting unmodified file in Diff mode shows empty diff state
    fireEvent.change(screen.getByLabelText('Select modified file'), {
      target: { value: 'pyproject.toml' },
    });
    expect(screen.getByText(/No modifications in this file yet/i)).toBeInTheDocument();
    expect(fakeMonaco.diffEditorEvents).toEqual([
      'create',
      'setModel:pair',
      'setModel:null',
      'dispose',
    ]);

    // Back to Code view and revert restores clean state
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revert File' }));
    expect(screen.getByText('No local changes')).toBeInTheDocument();

    // Theme toggle switches Monaco theme without recreating editor
    const editorCountBeforeTheme = fakeMonaco.createdCodeEditors.length;
    fireEvent.click(screen.getByRole('button', { name: 'Toggle color theme' }));
    expect(fakeMonaco.setThemeCalls).toContain('codeforge-light');
    expect(fakeMonaco.createdCodeEditors.length).toBe(editorCountBeforeTheme);

    // Brief tab displays API-driven summary, symptoms, constraints, and protected paths
    fireEvent.click(screen.getByRole('tab', { name: 'Brief' }));
    expect(screen.getByText('API brief summary for order leak.')).toBeInTheDocument();
    expect(screen.getByText('API symptom: pool stalls at 5 leases.')).toBeInTheDocument();
    expect(screen.getByText('API constraint: keep pool size fixed at 5.')).toBeInTheDocument();
    expect(screen.getByText('Observed Symptoms')).toBeInTheDocument();
    expect(screen.getByText('Constraints')).toBeInTheDocument();
    expect(screen.getByText('Protected Paths')).toBeInTheDocument();
    expect(screen.getByText(/hidden_tests\//)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Files/i }));

    // Coach slot opens and closes cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Toggle Socratic Coach slot' }));
    expect(screen.getByText('Socratic Coach')).toBeInTheDocument();
    expect(screen.getByText('Phase 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close slot' }));
    expect(screen.queryByText('Socratic Coach')).not.toBeInTheDocument();

    // Closing all tabs renders empty editor state
    fireEvent.click(screen.getByRole('button', { name: 'Close order_service.py' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close pyproject.toml' }));
    expect(
      screen.getByText('No file open. Select a file from the File Explorer.')
    ).toBeInTheDocument();
  });

  it('runs tests, handles shortcuts, displays telemetry/stderr/AST/history, and enforces submit modal cancel & lock', async () => {
    let resolveRun!: (res: ExecutionResponse) => void;
    const runPublicTests = vi
      .fn<ICodeForgeApiClient['runPublicTests']>()
      .mockImplementationOnce(
        () =>
          new Promise<ExecutionResponse>((resolve) => {
            resolveRun = resolve;
          })
      )
      .mockResolvedValueOnce(
        makeExecution({
          status: ExecutionStatus.AST_VIOLATION,
          exitCode: 1,
          passedCount: 0,
          failedCount: 0,
          stdout: '',
          stderr: 'Banned symbol os.system detected',
          outputTruncated: true,
          astSummary: {
            modifiedFunctions: ['process_order'],
            modifiedClasses: [],
            complexityDelta: 0,
            locDelta: 1,
            bannedViolations: ['os.system'],
            sanitizedDiff: '+os.system("id")',
          },
        })
      );

    const api = makeMockApi({ runPublicTests });
    const fakeMonaco = createFakeMonacoRuntime();
    const store = createWorkspaceStore({ apiClient: api, config });

    render(
      <ThemeProvider>
        <WorkspaceShell
          slug="py-order-leak"
          initialMode="B2B_OA"
          store={store}
          loadMonaco={fakeMonaco.loadMonaco}
        />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByTitle('B2B OA Remaining Time')).toBeInTheDocument();
    });

    // Run public tests via button -> disables controls with Running…
    fireEvent.click(screen.getByRole('button', { name: /Run Tests/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Running/i })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
    });

    await act(async () => {
      resolveRun(makeExecution({ stderr: 'minor warning', outputTruncated: true }));
    });

    await waitFor(() => {
      expect(screen.getByText('PASSED')).toBeInTheDocument();
      expect(screen.getByText('64 KB TRUNCATED')).toBeInTheDocument();
      expect(screen.getByText('minor warning')).toBeInTheDocument();
    });

    // Ctrl/Cmd+B toggles sidebar
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(screen.queryByRole('tree')).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(screen.getByRole('tree')).toBeInTheDocument();

    // Cursor movement updates status bar and Monaco Ctrl/Cmd+Enter command runs tests
    const editorInstance = fakeMonaco.createdCodeEditors[0];
    act(() => {
      editorInstance.triggerCursor(12, 8);
    });
    expect(screen.getByText('Ln 12, Col 8')).toBeInTheDocument();

    // Ctrl/Cmd+Enter triggers second run (AST_VIOLATION -> auto-switches to AST Audit tab)
    act(() => {
      editorInstance.triggerCommand(
        fakeMonaco.monaco.KeyMod.CtrlCmd | fakeMonaco.monaco.KeyCode.Enter
      );
    });
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('os.system');
    });

    // History tab shows both runs and clicking first entry reloads it
    fireEvent.click(screen.getByRole('tab', { name: /History/i }));
    const historyButtons = screen.getAllByRole('button', { name: /Public Run/i });
    expect(historyButtons).toHaveLength(2);
    fireEvent.click(historyButtons[1]);
    expect(screen.getByText('PASSED')).toBeInTheDocument();

    // Open Submit modal and Cancel -> ZERO submitSolution calls
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.submitSolution).not.toHaveBeenCalled();

    // Open Submit modal and press Esc -> ZERO submitSolution calls
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.submitSolution).not.toHaveBeenCalled();

    // Confirm Submit -> locks session SUBMITTED and surfaces Result inside console tab (no top header shift)
    act(() => {
      fakeMonaco.models
        .get('file:///workspace/src/order_service.py')
        ?.triggerEdit('def process_order():\n    return True\n');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Submit' }));

    await waitFor(() => {
      expect(screen.getByText('SUBMITTED')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Result' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(
        screen.getByText('Submission Passed All Deterministic Gates')
      ).toBeInTheDocument();
    });
    expect(document.querySelector('.submitted-banner')).toBeNull();
    expect(screen.getByText('2 passed')).toHaveClass('stat-add');
    expect(screen.getByText(/Public 1 · Hidden 1/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Run Tests/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();

    // Continue Editing (New Attempt) opens fresh ACTIVE session while preserving submitted edits
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue Editing (New Attempt)' })
    );
    await waitFor(() => {
      expect(screen.queryByText('SUBMITTED')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Run Tests/i })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
    });
    expect(store.getState().files['src/order_service.py'].content).toBe(
      'def process_order():\n    return True\n'
    );
    expect(store.getState().files['src/order_service.py'].isDirty).toBe(true);

    // Submit again and click Reset to Baseline -> reverts buffers back to pristine baseline
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Submit' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reset to Baseline' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset to Baseline' }));
    await waitFor(() => {
      expect(screen.queryByText('SUBMITTED')).not.toBeInTheDocument();
      expect(screen.getByText('No local changes')).toBeInTheDocument();
    });
    expect(store.getState().files['src/order_service.py'].content).toBe(
      'def process_order():\n    return False\n'
    );
  });

  it('surfaces workspace load failure, 429/503 alerts, and Redis sync error retry cleanly', async () => {
    const getChallenge = vi
      .fn<ICodeForgeApiClient['getChallenge']>()
      .mockRejectedValueOnce(new Error('Challenge missing'))
      .mockResolvedValueOnce(makeChallenge());

    const runPublicTests = vi
      .fn<ICodeForgeApiClient['runPublicTests']>()
      .mockRejectedValueOnce(new ApiClientError(429, 'RATE_LIMITED', 'Rate limit hit', 15))
      .mockRejectedValueOnce(
        new ApiClientError(503, 'POOL_EXHAUSTED', 'All sandbox workers busy')
      );

    const syncPatch = vi
      .fn<ICodeForgeApiClient['syncPatch']>()
      .mockRejectedValueOnce(new Error('Redis offline'))
      .mockResolvedValueOnce({ saved: true, bytes: 12 });

    const api = makeMockApi({ getChallenge, runPublicTests, syncPatch });
    const fakeMonaco = createFakeMonacoRuntime();
    const store = createWorkspaceStore({ apiClient: api, config });

    render(
      <ThemeProvider>
        <WorkspaceShell
          slug="py-order-leak"
          store={store}
          loadMonaco={fakeMonaco.loadMonaco}
        />
      </ThemeProvider>
    );

    // Initial load error shows Start Fresh Session recovery button
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Challenge missing');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Start Fresh Session' }));
    await waitFor(() => {
      expect(screen.getByRole('tree')).toBeInTheDocument();
    });

    // 429 error banner
    fireEvent.click(screen.getByRole('button', { name: /Run Tests/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('429 Too Many Requests');
      expect(screen.getByRole('alert')).toHaveTextContent('Retry in 15 seconds');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // 503 error banner
    fireEvent.click(screen.getByRole('button', { name: /Run Tests/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('503 Service Unavailable');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    // Edit triggers debounced Redis sync failure -> neutral sync pill + dismissible alert with Retry Sync
    act(() => {
      fakeMonaco.models
        .get('file:///workspace/src/order_service.py')
        ?.triggerEdit('def process_order():\n    return True\n');
    });

    await waitFor(() => {
      expect(screen.getByText('Sync failed — retry on Run')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('Patch Sync Failed');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry Sync' }));
    await waitFor(() => {
      expect(screen.getByText(/Synced · \d+ B/)).toBeInTheDocument();
    });
  });

  it('never fabricates PASSED on refreshed submitted sessions and hides retry buttons for locked OA assessments', async () => {
    const submittedSession = makeSession({
      id: 'sess-refreshed-unknown',
      status: 'SUBMITTED',
      mode: 'B2B_OA',
      oaAssessmentId: '99999999-9999-4999-8999-999999999999',
      submittedAt: new Date().toISOString(),
      latestSubmission: null,
    });

    const api = makeMockApi({
      getSession: vi.fn(async () => submittedSession),
    });
    const fakeMonaco = createFakeMonacoRuntime();
    const store = createWorkspaceStore({ apiClient: api, config });

    render(
      <ThemeProvider>
        <WorkspaceShell
          slug="py-order-leak"
          initialMode="B2B_OA"
          initialSessionId="sess-refreshed-unknown"
          store={store}
          loadMonaco={fakeMonaco.loadMonaco}
        />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(
        screen.getByText('Session Submitted — Evaluation summary unavailable')
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByText('Submission Passed All Deterministic Gates')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Continue Editing (New Attempt)' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Reset to Baseline' })
    ).not.toBeInTheDocument();
  });

  it('instruments Monaco onDidPaste, visibilitychange/pagehide lifecycle, and removes listeners on unmount', async () => {
    const ingestTelemetry = vi.fn(async (req) => ({
      accepted: req.events.length,
      sessionId: req.sessionId,
      highestSeqId: req.events[req.events.length - 1].seqId,
      receivedAt: '2026-12-17T00:00:00.000Z',
    }));
    const api = makeMockApi({ ingestTelemetry });
    const fakeMonaco = createFakeMonacoRuntime();
    const store = createWorkspaceStore({ apiClient: api, config, telemetryStorage: null });

    const { unmount } = render(
      <ThemeProvider>
        <WorkspaceShell
          slug="py-order-leak"
          initialMode="B2B_OA"
          store={store}
          loadMonaco={fakeMonaco.loadMonaco}
        />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('tree')).toBeInTheDocument();
    });

    // Large paste (>= 120 chars) in B2B_OA triggers immediate EDIT_BURST telemetry flush
    const editorInstance = fakeMonaco.createdCodeEditors[0];
    act(() => {
      editorInstance.triggerPaste('x'.repeat(140));
    });

    await waitFor(() => {
      expect(ingestTelemetry).toHaveBeenCalledTimes(1);
    });
    expect(ingestTelemetry.mock.calls[0][0].events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: 'EDIT_BURST',
          payload: expect.objectContaining({
            filePath: 'src/order_service.py',
            maxPasteChunkChars: 140,
          }),
        }),
      ])
    );

    // visibilitychange -> hidden triggers keepalive flush
    const origVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => {
      expect(ingestTelemetry).toHaveBeenCalledTimes(2);
    });
    expect(ingestTelemetry.mock.calls[1][1]).toEqual({ keepalive: true });
    expect(ingestTelemetry.mock.calls[1][0].events[0].eventType).toBe('SESSION_LIFECYCLE');
    expect(ingestTelemetry.mock.calls[1][0].events[0].payload.state).toBe('HIDDEN');

    // Unmount cleans up all window/document listeners (post-unmount events emit 0 calls)
    unmount();
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(ingestTelemetry).toHaveBeenCalledTimes(2);

    if (origVisibility) {
      Object.defineProperty(document, 'visibilityState', origVisibility);
    } else {
      delete (document as { visibilityState?: string }).visibilityState;
    }
  });
});
