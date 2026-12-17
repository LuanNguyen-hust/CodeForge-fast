// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ExecutionStatus,
  MAX_CHECKPOINT_LABEL_LENGTH,
  MAX_SESSION_CHECKPOINTS,
  type ChallengeDetail,
  type CreateCheckpointRequest,
  type ExecutionResponse,
  type SessionCheckpointRecord,
  type SessionSummary,
  type SubmitSolutionResponse,
} from '@codeforge/shared-types';
import type { MonacoRuntimeApi } from '../src/components/workspace/MonacoEditorPane';
import { WorkspaceShell } from '../src/components/workspace/WorkspaceShell';
import { ThemeProvider } from '../src/hooks/use-theme';
import { ApiClientError, type ICodeForgeApiClient } from '../src/lib/api-client';
import { loadWebConfig } from '../src/lib/config';
import type { IMonacoTextModel } from '../src/lib/monaco-model-manager';
import { generateUnifiedDiff } from '../src/lib/unified-diff';
import { createWorkspaceStore } from '../src/store/workspace-store';

function makeChallenge(): ChallengeDetail {
  return {
    id: 'ch-1',
    slug: 'py-order-leak',
    title: 'Fix Connection Pool Starvation in Order Service',
    difficulty: 'HARD',
    language: 'python',
    bannedPaths: ['hidden_tests/', 'pyproject.toml'],
    createdAt: '2026-12-06T00:00:00.000Z',
    files: [
      {
        path: 'pyproject.toml',
        content: '[project]\nname = "py-order-leak"\n',
        readOnly: true,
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
    id: 'sess-cp-1',
    userId: 'user-1',
    challengeId: 'ch-1',
    challengeSlug: 'py-order-leak',
    mode: 'B2C_TRAIN',
    oaAssessmentId: null,
    status: 'ACTIVE',
    lastFlushedSeqId: 0,
    startedAt: '2026-12-17T00:00:00.000Z',
    submittedAt: null,
    currentPatch: '',
    ...overrides,
  };
}

function makeExecution(overrides?: Partial<ExecutionResponse>): ExecutionResponse {
  return {
    status: ExecutionStatus.PASSED,
    exitCode: 0,
    stdout: '2 passed',
    stderr: '',
    outputTruncated: false,
    peakMemoryKb: 1024,
    cpuTimeUs: 5000,
    passedCount: 2,
    failedCount: 0,
    astSummary: {
      modifiedFunctions: ['process_order'],
      modifiedClasses: [],
      complexityDelta: 0,
      locDelta: 1,
      bannedViolations: [],
      sanitizedDiff: '',
    },
    ...overrides,
  };
}

function makeCheckpointRecord(
  index: number,
  overrides?: Partial<SessionCheckpointRecord>
): SessionCheckpointRecord {
  return {
    id: `cp-${index}`,
    sessionId: 'sess-cp-1',
    checkpointIndex: index,
    label: `Checkpoint #${index}`,
    gitPatch: '',
    diffHash: `hash${String(index).padStart(3, '0')}abcdef1234`,
    patchBytes: 0,
    filesTouched: [],
    locDelta: 0,
    publicTestsPassed: null,
    publicTestsFailed: null,
    createdAt: '2026-12-17T00:01:00.000Z',
    ...overrides,
  };
}

function createFakeMonacoRuntime() {
  const models = new Map<string, IMonacoTextModel & { triggerEdit: (next: string) => void }>();

  const monaco: MonacoRuntimeApi = {
    KeyMod: { CtrlCmd: 2048 },
    KeyCode: { Enter: 3, KeyB: 32 },
    Uri: {
      parse: (value: string) => ({ toString: () => value }),
    },
    editor: {
      setTheme: () => undefined,
      getModel(uri) {
        return models.get(uri.toString()) ?? null;
      },
      createModel(value, language, uri) {
        const key = uri.toString();
        let currentValue = value;
        const listeners = new Set<() => void>();
        const model = {
          uri,
          getValue: () => currentValue,
          setValue: (next: string) => {
            currentValue = next;
            listeners.forEach((fn) => fn());
          },
          getValueInRange: () => currentValue,
          getLanguageId: () => language ?? 'plaintext',
          onDidChangeContent: (cb: () => void) => {
            listeners.add(cb);
            return { dispose: () => listeners.delete(cb) };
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
      setModelLanguage: () => undefined,
      create() {
        let currentModel: IMonacoTextModel | null = null;
        return {
          getModel: () => currentModel,
          setModel: (model) => {
            currentModel = model;
          },
          saveViewState: () => null,
          restoreViewState: () => undefined,
          updateOptions: () => undefined,
          onDidChangeCursorPosition: () => ({ dispose: () => undefined }),
          onDidPaste: () => ({ dispose: () => undefined }),
          addCommand: () => 'cmd',
          dispose: () => undefined,
        };
      },
      createDiffEditor() {
        return {
          setModel: () => undefined,
          dispose: () => undefined,
        };
      },
    },
  };

  return { monaco, models, loadMonaco: async () => monaco };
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
      const execution = makeExecution({ passedCount: 3 });
      return {
        submission: {
          id: 'sub-1',
          sessionId: 'sess-cp-1',
          executionStatus: ExecutionStatus.PASSED,
          deterministicPass: true,
          publicTestsPassed: 1,
          hiddenTestsPassed: 2,
          peakMemoryKb: 1024,
          cpuTimeUs: 5000,
          astDiffSummary: execution.astSummary!,
          createdAt: '2026-12-17T00:10:00.000Z',
        },
        execution,
      } satisfies SubmitSolutionResponse;
    }),
    listCheckpoints: vi.fn(async () => ({
      sessionId: 'sess-cp-1',
      maxCheckpoints: MAX_SESSION_CHECKPOINTS,
      checkpoints: [],
    })),
    createCheckpoint: vi.fn(async (_sessionId, input?: CreateCheckpointRequest) => {
      const patch = input?.gitPatch ?? '';
      return makeCheckpointRecord(1, {
        label: input?.label ?? 'Checkpoint #1',
        gitPatch: patch,
        diffHash: 'a1b2c3d4e5f6',
        patchBytes: Buffer.byteLength(patch, 'utf8'),
        filesTouched: patch ? ['src/order_service.py'] : [],
        locDelta: patch ? 1 : 0,
        publicTestsPassed: 2,
        publicTestsFailed: 0,
      });
    }),
    ...overrides,
  };
}

describe('Session Checkpoints UX & Store Actions', () => {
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

  it('Happy Path: hydrates empty state, saves checkpoint, diffs vs current, restores snapshot, and submits selected checkpoint without gitPatch', async () => {
    const fixedPatch = generateUnifiedDiff([
      {
        path: 'src/order_service.py',
        originalContent: 'def process_order():\n    return False\n',
        content: 'def process_order():\n    return True\n',
      },
    ]);

    const api = makeMockApi({
      createCheckpoint: vi.fn(async (_sid, input) =>
        makeCheckpointRecord(1, {
          label: input?.label ?? 'Checkpoint #1',
          gitPatch: input?.gitPatch ?? '',
          diffHash: 'deadbeef123456',
          patchBytes: Buffer.byteLength(input?.gitPatch ?? '', 'utf8'),
          filesTouched: ['src/order_service.py'],
          locDelta: 1,
          publicTestsPassed: 2,
          publicTestsFailed: 0,
        })
      ),
    });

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

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Checkpoints (0/10)' })).toBeInTheDocument();
    });
    expect(api.listCheckpoints).toHaveBeenCalledWith('sess-cp-1', expect.any(AbortSignal));

    // Open popover -> sees empty state
    fireEvent.click(screen.getByRole('button', { name: 'Checkpoints (0/10)' }));
    const dialog = screen.getByRole('dialog', { name: 'Session checkpoints' });
    expect(
      within(dialog).getByText(/No checkpoints saved yet/i)
    ).toBeInTheDocument();

    // Edit file, then save checkpoint with a label
    act(() => {
      store.getState().updateFileContent('src/order_service.py', 'def process_order():\n    return True\n');
    });

    fireEvent.change(within(dialog).getByLabelText('Checkpoint label'), {
      target: { value: '  fix pool leak  ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Checkpoint (0/10)' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Checkpoints (1/10)' })).toBeInTheDocument();
    });

    // Flushed patch sync before createCheckpoint and trimmed label
    expect(api.syncPatch).toHaveBeenCalledWith('sess-cp-1', fixedPatch, expect.any(AbortSignal));
    expect(api.createCheckpoint).toHaveBeenCalledWith('sess-cp-1', {
      label: 'fix pool leak',
      gitPatch: fixedPatch,
    });

    expect(within(dialog).getByText('#1')).toBeInTheDocument();
    expect(within(dialog).getByText('fix pool leak')).toBeInTheDocument();
    expect(within(dialog).getByText('deadbee')).toBeInTheDocument();
    expect(within(dialog).getByText('2 passed')).toBeInTheDocument();

    // Diff vs Current immediately after save -> Identical
    fireEvent.click(within(dialog).getByRole('button', { name: 'Diff vs Current' }));
    expect(within(dialog).getByText('Identical to current workspace')).toBeInTheDocument();

    // Edit current workspace to something broken -> Diff vs Current shows real unified diff lines
    act(() => {
      store.getState().updateFileContent('src/order_service.py', 'def process_order():\n    return "broken"\n');
    });

    await waitFor(() => {
      const pre = within(dialog).getByText((_content, node) =>
        Boolean(node?.tagName === 'PRE' && node.textContent?.includes('+    return "broken"'))
      );
      expect(pre.textContent).toContain('-    return True');
    });

    // Restore reverts buffer back to checkpoint snapshot and schedules patch sync
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    expect(store.getState().files['src/order_service.py'].content).toBe(
      'def process_order():\n    return True\n'
    );
    expect(within(dialog).getByText('Identical to current workspace')).toBeInTheDocument();

    // Edit workspace again to confirm submit-from-checkpoint re-syncs read-only buffers to checkpoint
    act(() => {
      store.getState().updateFileContent('src/order_service.py', 'def process_order():\n    return None\n');
    });

    // Select for Submit opens SubmitConfirmationModal pre-targeted at #1
    fireEvent.click(within(dialog).getByRole('button', { name: 'Select for Submit' }));
    const submitDialog = screen.getByRole('dialog', {
      name: /Submit Solution for Final Evaluation/i,
    });
    const select = within(submitDialog).getByLabelText('Submission Target') as HTMLSelectElement;
    expect(select.value).toBe('cp-1');
    expect(
      within(submitDialog).getByText(/Hidden tests will evaluate ONLY this single unified checkpoint patch/i)
    ).toBeInTheDocument();

    fireEvent.click(within(submitDialog).getByRole('button', { name: 'Confirm Submit' }));

    await waitFor(() => {
      expect(api.submitSolution).toHaveBeenCalledTimes(1);
    });
    expect(api.submitSolution).toHaveBeenCalledWith(
      'sess-cp-1',
      undefined,
      expect.any(AbortSignal),
      expect.objectContaining({ checkpointId: 'cp-1' })
    );

    // Read-only post-submit workspace reflects the submitted checkpoint's code
    await waitFor(() => {
      expect(store.getState().session?.status).toBe('SUBMITTED');
    });
    expect(store.getState().files['src/order_service.py'].content).toBe(
      'def process_order():\n    return True\n'
    );
  });

  it('Unhappy Paths: handles API failures, quota 10/10, label > 80 chars, modal cancel, and post-submit lock with zero unintended mutation', async () => {
    const quotaCheckpoints = Array.from({ length: MAX_SESSION_CHECKPOINTS }, (_, i) =>
      makeCheckpointRecord(i + 1, { label: `Snap ${i + 1}` })
    );

    const api = makeMockApi({
      createCheckpoint: vi.fn(async () => {
        throw new ApiClientError(503, 'CHECKPOINT_STORAGE_DOWN', 'Database unavailable');
      }),
    });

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

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Checkpoints (0/10)' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Checkpoints (0/10)' }));
    const dialog = screen.getByRole('dialog', { name: 'Session checkpoints' });

    // 1. Label > 80 chars rejected client-side with ZERO API calls
    const overLimitLabel = 'a'.repeat(MAX_CHECKPOINT_LABEL_LENGTH + 1);
    const input = within(dialog).getByLabelText('Checkpoint label') as HTMLInputElement;
    fireEvent.change(input, { target: { value: overLimitLabel } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Checkpoint (0/10)' }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent('80 characters or fewer');
    expect(api.createCheckpoint).not.toHaveBeenCalled();
    expect(store.getState().checkpoints).toHaveLength(0);

    // 2. API failure on saveCheckpoint surfaces role="alert", preserves checkpoints & label, clears busy state
    fireEvent.change(input, { target: { value: 'valid label' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Checkpoint (0/10)' }));

    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Database unavailable');
    });
    expect(store.getState().checkpoints).toHaveLength(0);
    expect(store.getState().checkpointSaving).toBe(false);
    expect(input.value).toBe('valid label');

    // Dismiss alert
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss' }));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();

    // 3. Quota 10/10 disables Save button and rejects saveCheckpoint with ZERO API calls
    act(() => {
      store.setState({ checkpoints: quotaCheckpoints });
    });
    const saveBtn = within(dialog).getByRole('button', { name: 'Save Checkpoint (10/10)' });
    expect(saveBtn).toBeDisabled();
    expect(input).toBeDisabled();

    (api.createCheckpoint as ReturnType<typeof vi.fn>).mockClear();
    const quotaResult = await store.getState().saveCheckpoint('extra');
    expect(quotaResult).toBeNull();
    expect(api.createCheckpoint).not.toHaveBeenCalled();
    expect(store.getState().checkpoints).toHaveLength(10);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Maximum of 10 checkpoints reached');

    // 4. Canceling SubmitConfirmationModal after clicking Select for Submit triggers ZERO submitSolution calls
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Select for Submit' })[0]);
    const submitDialog = screen.getByRole('dialog', {
      name: /Submit Solution for Final Evaluation/i,
    });
    fireEvent.click(within(submitDialog).getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('dialog', { name: /Submit Solution for Final Evaluation/i })
    ).not.toBeInTheDocument();
    expect(api.submitSolution).not.toHaveBeenCalled();

    // 5. Submitted session hides/disables Save & Restore controls, and restoreCheckpoint is a zero-mutation no-op
    act(() => {
      store.getState().updateFileContent('src/order_service.py', 'def process_order():\n    return "edited"\n');
    });
    await store.getState().submitSolution();
    expect(store.getState().session?.status).toBe('SUBMITTED');

    expect(store.getState().restoreCheckpoint('cp-1')).toBe(false);
    expect(store.getState().files['src/order_service.py'].content).toBe(
      'def process_order():\n    return "edited"\n'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Checkpoints (10/10)' }));
    const postSubmitDialog = screen.getByRole('dialog', { name: 'Session checkpoints' });
    expect(
      within(postSubmitDialog).queryByLabelText('Checkpoint label')
    ).not.toBeInTheDocument();
    expect(
      within(postSubmitDialog).queryByRole('button', { name: 'Restore' })
    ).not.toBeInTheDocument();
    expect(
      within(postSubmitDialog).queryByRole('button', { name: 'Select for Submit' })
    ).not.toBeInTheDocument();
  });

  it('Edge & Boundary Cases: whitespace-only label, 80-char boundary, in-flight busy state, nonexistent restore/submit, and target switching', async () => {
    let resolveCreate!: (cp: SessionCheckpointRecord) => void;
    const patch1 = generateUnifiedDiff([
      {
        path: 'src/order_service.py',
        originalContent: 'def process_order():\n    return False\n',
        content: 'def process_order():\n    return True\n',
      },
    ]);

    const createCheckpointMock = vi
      .fn<NonNullable<ICodeForgeApiClient['createCheckpoint']>>()
      .mockImplementationOnce(
        () =>
          new Promise<SessionCheckpointRecord>((resolve) => {
            resolveCreate = resolve;
          })
      )
      .mockResolvedValueOnce(
        makeCheckpointRecord(2, {
          label: 'b'.repeat(MAX_CHECKPOINT_LABEL_LENGTH),
          gitPatch: patch1,
          filesTouched: ['src/order_service.py'],
          publicTestsPassed: 0,
          publicTestsFailed: 1,
        })
      );

    const api = makeMockApi({
      listCheckpoints: vi.fn(async () => {
        throw new Error('Transient checkpoint list timeout');
      }),
      createCheckpoint: createCheckpointMock,
    });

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

    // Non-fatal listCheckpoints failure still leaves workspace ready with checkpointError set
    await waitFor(() => {
      expect(store.getState().workspaceStatus).toBe('ready');
      expect(store.getState().checkpointError).toBe('Transient checkpoint list timeout');
    });

    // restoreCheckpoint with nonexistent ID returns false with zero mutation
    const filesBefore = store.getState().files;
    const revBefore = store.getState().patchRevision;
    expect(store.getState().restoreCheckpoint('nonexistent-id')).toBe(false);
    expect(store.getState().files).toBe(filesBefore);
    expect(store.getState().patchRevision).toBe(revBefore);

    // submitSolution with nonexistent checkpointId fails before calling API
    const badSubmit = await store.getState().submitSolution('nonexistent-id');
    expect(badSubmit).toBeNull();
    expect(store.getState().executionError).toContain('nonexistent-id');
    expect(api.submitSolution).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Checkpoints (0/10)' }));
    const dialog = screen.getByRole('dialog', { name: 'Session checkpoints' });

    // Whitespace-only label omits `label` in createCheckpoint payload & shows in-flight Saving… disabled state
    const input = within(dialog).getByLabelText('Checkpoint label');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Checkpoint (0/10)' }));

    await waitFor(() => {
      expect(createCheckpointMock).toHaveBeenCalledTimes(1);
    });
    expect(createCheckpointMock.mock.calls[0][1]).toEqual({ gitPatch: '' });
    expect(within(dialog).getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(input).toBeDisabled();

    // Resolve first checkpoint (untested)
    await act(async () => {
      resolveCreate(makeCheckpointRecord(1, { publicTestsPassed: null, publicTestsFailed: null }));
    });
    await waitFor(() => {
      expect(within(dialog).getByText('Untested')).toBeInTheDocument();
    });

    // Exact 80-char label boundary is allowed
    const exact80 = 'b'.repeat(MAX_CHECKPOINT_LABEL_LENGTH);
    act(() => {
      store.getState().updateFileContent('src/order_service.py', 'def process_order():\n    return True\n');
    });
    fireEvent.change(input, { target: { value: exact80 } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Checkpoint (1/10)' }));

    await waitFor(() => {
      expect(createCheckpointMock).toHaveBeenCalledTimes(2);
    });
    expect(createCheckpointMock.mock.calls[1][1]).toEqual({
      label: exact80,
      gitPatch: patch1,
    });
    expect(within(dialog).getByText('0 passed / 1 failed')).toBeInTheDocument();

    // Select for Submit -> switch Submission Target from checkpoint back to Current Workspace -> submits current patch WITHOUT checkpointId
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Select for Submit' })[0]);
    const submitDialog = screen.getByRole('dialog', {
      name: /Submit Solution for Final Evaluation/i,
    });
    const select = within(submitDialog).getByLabelText('Submission Target') as HTMLSelectElement;
    expect(select.value).toBe('cp-2');

    fireEvent.change(select, { target: { value: '' } });
    expect(select.value).toBe('');
    expect(within(submitDialog).getByText('Diff Summary')).toBeInTheDocument();

    fireEvent.click(within(submitDialog).getByRole('button', { name: 'Confirm Submit' }));
    await waitFor(() => {
      expect(api.submitSolution).toHaveBeenCalledTimes(1);
    });
    expect(api.submitSolution).toHaveBeenCalledWith(
      'sess-cp-1',
      patch1,
      expect.any(AbortSignal),
      expect.objectContaining({ expectedLastSeqId: expect.any(Number) })
    );
    const submitOpts = (api.submitSolution as ReturnType<typeof vi.fn>).mock.calls[0][3];
    expect(submitOpts?.checkpointId).toBeUndefined();

    // dispose() resets checkpoint state
    store.getState().dispose();
    expect(store.getState().checkpoints).toEqual([]);
    expect(store.getState().checkpointsLoading).toBe(false);
    expect(store.getState().checkpointSaving).toBe(false);
    expect(store.getState().checkpointError).toBeNull();
  });
});
