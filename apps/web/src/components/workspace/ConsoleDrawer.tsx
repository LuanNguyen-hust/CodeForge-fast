'use client';

import {
  ExecutionStatus,
  type ExecutionResponse,
  type SessionSummary,
  type SubmissionRecord,
} from '@codeforge/shared-types';
import {
  classifyDiffLine,
  formatCpuUs,
  formatMemoryKb,
  formatSignedDelta,
  getExecutionStatusPillClass,
} from '../../lib/formatters';
import type { PatchSyncStatus } from '../../lib/patch-sync-scheduler';
import type { DiffStats } from '../../lib/unified-diff';
import type { ExecutionErrorInfo, ExecutionLogEntry } from '../../store/workspace-store';

export type ConsoleTab = 'output' | 'ast' | 'result' | 'history';

export interface ConsoleDrawerProps {
  height: number;
  collapsed: boolean;
  activeTab: ConsoleTab;
  onSelectTab: (tab: ConsoleTab) => void;
  onToggleCollapse: () => void;
  session: SessionSummary | null;
  lastSubmission: SubmissionRecord | null;
  lastExecution: ExecutionResponse | null;
  diffStats: DiffStats;
  displayedExecution: ExecutionResponse | null;
  activeHistoryId: string | null;
  executionHistory: readonly ExecutionLogEntry[];
  onSelectHistoryEntry: (entry: ExecutionLogEntry) => void;
  executionErrorInfo: ExecutionErrorInfo | null;
  onDismissExecutionError: () => void;
  syncStatus: PatchSyncStatus;
  syncError: string | null;
  showSyncWarning: boolean;
  onDismissSyncWarning: () => void;
  onRetrySync: () => void;
  onContinueEditingNewAttempt: () => void;
  onResetToBaseline: () => void;
}

function formatEntryTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function renderSanitizedDiffLines(sanitizedDiff: string) {
  const lines = sanitizedDiff.split('\n');
  return lines.map((line, idx) => {
    const kind = classifyDiffLine(line);
    const suffix = idx < lines.length - 1 ? '\n' : '';
    if (kind === 'meta') {
      return (
        <span key={idx} className="diff-line-meta">
          {line}
          {suffix}
        </span>
      );
    }
    if (kind === 'hunk') {
      return (
        <span key={idx} className="diff-line-hunk">
          {line}
          {suffix}
        </span>
      );
    }
    if (kind === 'add') {
      return (
        <span key={idx} className="diff-line-add">
          {line}
          {suffix}
        </span>
      );
    }
    if (kind === 'del') {
      return (
        <span key={idx} className="diff-line-del">
          {line}
          {suffix}
        </span>
      );
    }
    return (
      <span key={idx}>
        {line}
        {suffix}
      </span>
    );
  });
}

export function ConsoleDrawer({
  height,
  collapsed,
  activeTab,
  onSelectTab,
  onToggleCollapse,
  session,
  lastSubmission,
  lastExecution,
  diffStats,
  displayedExecution,
  activeHistoryId,
  executionHistory,
  onSelectHistoryEntry,
  executionErrorInfo,
  onDismissExecutionError,
  syncStatus,
  syncError,
  showSyncWarning,
  onDismissSyncWarning,
  onRetrySync,
  onContinueEditingNewAttempt,
  onResetToBaseline,
}: ConsoleDrawerProps) {
  const ast = displayedExecution?.astSummary ?? null;
  const bannedViolations = ast?.bannedViolations ?? [];
  const hasAstViolations = bannedViolations.length > 0;
  const isSubmitted = Boolean(session && session.status !== 'ACTIVE');
  const isLockedOaAssessment = Boolean(
    session && session.mode === 'B2B_OA' && session.oaAssessmentId
  );

  const hasSubmissionVerdict = Boolean(lastSubmission || lastExecution);
  const submissionVerdictStatus =
    lastSubmission?.executionStatus ?? lastExecution?.status ?? null;
  const submissionPassed = hasSubmissionVerdict
    ? (lastSubmission?.deterministicPass ?? submissionVerdictStatus === ExecutionStatus.PASSED)
    : false;
  const submissionPassedCount =
    lastExecution?.passedCount ??
    (lastSubmission
      ? lastSubmission.publicTestsPassed + lastSubmission.hiddenTestsPassed
      : 0);
  const submissionFailedCount =
    lastExecution?.failedCount ?? (hasSubmissionVerdict && submissionPassed ? 0 : 1);
  const submissionExitCode =
    lastExecution?.exitCode ?? (hasSubmissionVerdict && submissionPassed ? 0 : 1);
  const submissionMemoryKb =
    lastExecution?.peakMemoryKb ?? lastSubmission?.peakMemoryKb ?? 0;
  const submissionCpuUs = lastExecution?.cpuTimeUs ?? lastSubmission?.cpuTimeUs ?? 0;

  return (
    <section
      className={`ide-console ${collapsed ? 'collapsed' : ''}`}
      style={{ height: collapsed ? '36px' : `${height}px` }}
      aria-label="Execution console and telemetry"
    >
      <div className="console-header">
        <div className="console-header-left">
          {displayedExecution ? (
            <>
              <span
                className={`pill ${getExecutionStatusPillClass(displayedExecution.status)}`}
              >
                {displayedExecution.status}
              </span>
              <span className="console-counts">
                {displayedExecution.passedCount} passed · {displayedExecution.failedCount}{' '}
                failed · exit {displayedExecution.exitCode}
              </span>
              <div className="telemetry-pills">
                <span className="metric-chip" title="cgroups v2 memory.peak">
                  RAM <strong>{formatMemoryKb(displayedExecution.peakMemoryKb)}</strong>
                </span>
                <span className="metric-chip" title="wait4() rusage user+sys">
                  CPU <strong>{formatCpuUs(displayedExecution.cpuTimeUs)}</strong>
                </span>
                {displayedExecution.outputTruncated && (
                  <span className="pill pill-warn">64 KB TRUNCATED</span>
                )}
              </div>
            </>
          ) : (
            <>
              <span className="pill pill-neutral">READY</span>
              <span className="console-counts">
                Run tests to inspect output and telemetry
              </span>
            </>
          )}
        </div>

        <div className="console-header-right">
          <div className="console-tabs" role="tablist">
            <button
              type="button"
              className={`panel-tab ${activeTab === 'output' ? 'active' : ''}`}
              role="tab"
              aria-selected={activeTab === 'output'}
              onClick={() => onSelectTab('output')}
            >
              Test Output
            </button>
            <button
              type="button"
              className={`panel-tab ${activeTab === 'ast' ? 'active' : ''}`}
              role="tab"
              aria-selected={activeTab === 'ast'}
              onClick={() => onSelectTab('ast')}
            >
              AST Audit{' '}
              {hasAstViolations && (
                <span className="violation-dot" aria-label="AST violation">
                  !
                </span>
              )}
            </button>
            <button
              type="button"
              className={`panel-tab ${activeTab === 'result' ? 'active' : ''}`}
              role="tab"
              aria-selected={activeTab === 'result'}
              onClick={() => onSelectTab('result')}
            >
              Result
            </button>
            <button
              type="button"
              className={`panel-tab ${activeTab === 'history' ? 'active' : ''}`}
              role="tab"
              aria-selected={activeTab === 'history'}
              onClick={() => onSelectTab('history')}
            >
              History <span className="count-badge">{executionHistory.length}</span>
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleCollapse}
            title="Collapse/Expand Console"
            aria-label="Toggle console"
            aria-expanded={!collapsed}
          >
            {collapsed ? '⌃' : '⌄'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="console-body">
          {executionErrorInfo && (
            <div className="alert-banner" role="alert">
              <div className="alert-content">
                <strong>{executionErrorInfo.title}</strong>
                <span>{executionErrorInfo.message}</span>
              </div>
              <button
                type="button"
                className="btn btn-xs btn-ghost"
                onClick={onDismissExecutionError}
              >
                Dismiss
              </button>
            </div>
          )}

          {syncStatus === 'error' && showSyncWarning && (
            <div className="alert-banner" role="alert">
              <div className="alert-content">
                <strong>Patch Sync Failed</strong>
                <span>
                  {syncError ??
                    'Background Redis patch sync failed. Retry or Run Tests to flush.'}
                </span>
              </div>
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-xs btn-secondary"
                  onClick={onRetrySync}
                >
                  Retry Sync
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={onDismissSyncWarning}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {activeTab === 'output' && (
            <div className="console-panel">
              <pre className="terminal-output">
                {displayedExecution
                  ? displayedExecution.stdout || '(no stdout emitted)'
                  : 'Ready. Click "Run Tests" (Ctrl/Cmd + Enter) to execute public tests inside an isolated --network none sandbox.'}
              </pre>
              {displayedExecution?.stderr && (
                <pre className="terminal-stderr">{displayedExecution.stderr}</pre>
              )}
            </div>
          )}

          {activeTab === 'ast' && (
            <div className="console-panel">
              {hasAstViolations && (
                <div className="alert-banner alert-danger" role="alert">
                  <div>
                    <strong>Gate 2 AST Violation — Blocked Before Execution</strong>
                    <p className="mono-subtle">
                      Violated symbols: {bannedViolations.join(', ')}
                    </p>
                  </div>
                </div>
              )}

              <div className="ast-grid">
                <div className="ast-card">
                  <span className="ast-label">Modified Functions</span>
                  <div className="chip-wrap">
                    {ast && ast.modifiedFunctions.length > 0 ? (
                      ast.modifiedFunctions.map((fn) => (
                        <span key={fn} className="code-chip">
                          {fn}
                        </span>
                      ))
                    ) : (
                      <span className="muted">None</span>
                    )}
                  </div>
                </div>
                <div className="ast-card">
                  <span className="ast-label">Modified Classes</span>
                  <div className="chip-wrap">
                    {ast && ast.modifiedClasses.length > 0 ? (
                      ast.modifiedClasses.map((cls) => (
                        <span key={cls} className="code-chip">
                          {cls}
                        </span>
                      ))
                    ) : (
                      <span className="muted">None</span>
                    )}
                  </div>
                </div>
                <div className="ast-card ast-metrics-card">
                  <div>
                    <span className="ast-label">Complexity Δ</span>
                    <div className="ast-metric-value">
                      {formatSignedDelta(ast?.complexityDelta ?? 0)}
                    </div>
                  </div>
                  <div>
                    <span className="ast-label">LOC Δ</span>
                    <div className="ast-metric-value">
                      {formatSignedDelta(ast?.locDelta ?? 0)}
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <span className="ast-label">
                  Comment-Stripped Sanitized Diff (Anti-Spoofing Preview)
                </span>
                <pre className="terminal-output terminal-compact">
                  {ast?.sanitizedDiff ? (
                    renderSanitizedDiffLines(ast.sanitizedDiff)
                  ) : (
                    <span className="muted">
                      {displayedExecution
                        ? 'No structural diff detected.'
                        : 'Run tests or submit to compute native tree-sitter AST structural audit.'}
                    </span>
                  )}
                </pre>
              </div>
            </div>
          )}

          {activeTab === 'result' && (
            <div className="console-panel">
              {isSubmitted ? (
                <div className="submission-result-panel">
                  <div
                    className={`result-verdict-row ${
                      !hasSubmissionVerdict
                        ? ''
                        : submissionPassed
                          ? 'verdict-pass'
                          : 'verdict-fail'
                    }`}
                    role="status"
                    aria-live="polite"
                  >
                    <div className="result-verdict-left">
                      <span
                        className={`pill ${
                          submissionVerdictStatus
                            ? getExecutionStatusPillClass(submissionVerdictStatus)
                            : 'pill-neutral'
                        }`}
                      >
                        {submissionVerdictStatus ?? session?.status ?? 'SUBMITTED'}
                      </span>
                      <strong>
                        {!hasSubmissionVerdict
                          ? 'Session Submitted — Evaluation summary unavailable'
                          : submissionPassed
                            ? 'Submission Passed All Deterministic Gates'
                            : `Submission Recorded — ${submissionVerdictStatus}`}
                      </strong>
                      <span className="pill pill-neutral">Read-Only Lock</span>
                    </div>
                    {!isLockedOaAssessment && (
                      <div className="result-verdict-actions">
                        <button
                          type="button"
                          className="btn btn-xs btn-warning"
                          onClick={onContinueEditingNewAttempt}
                        >
                          Continue Editing (New Attempt)
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-neutral"
                          onClick={onResetToBaseline}
                        >
                          Reset to Baseline
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="ast-grid">
                    <div className="ast-card">
                      <span className="ast-label">Deterministic Tests</span>
                      <div className="mono-subtle">
                        <span className="stat-add">{submissionPassedCount} passed</span> ·{' '}
                        {submissionFailedCount > 0 ? (
                          <span className="stat-del">{submissionFailedCount} failed</span>
                        ) : (
                          `${submissionFailedCount} failed`
                        )}{' '}
                        · exit {submissionExitCode}
                      </div>
                      {lastSubmission && (
                        <div className="mono-subtle">
                          Public {lastSubmission.publicTestsPassed} · Hidden{' '}
                          {lastSubmission.hiddenTestsPassed}
                        </div>
                      )}
                    </div>
                    <div className="ast-card">
                      <span className="ast-label">Sandbox Telemetry</span>
                      <div className="mono-subtle">
                        RAM {formatMemoryKb(submissionMemoryKb)} · CPU{' '}
                        {formatCpuUs(submissionCpuUs)}
                      </div>
                    </div>
                    <div className="ast-card">
                      <span className="ast-label">Submitted Patch</span>
                      <div className="mono-subtle">
                        {diffStats.modifiedFileCount > 0 ? (
                          <>
                            <span className="stat-add">+{diffStats.linesAdded}</span>{' '}
                            <span className="stat-del">-{diffStats.linesRemoved}</span> ·{' '}
                            {diffStats.modifiedFileCount} file
                            {diffStats.modifiedFileCount > 1 ? 's' : ''}
                          </>
                        ) : (
                          'Baseline (0 modified files)'
                        )}
                      </div>
                    </div>
                  </div>

                  <p className="muted result-footnote">
                    Submitted sessions stay immutable for evaluation history. Choose{' '}
                    <strong>Continue Editing (New Attempt)</strong> to branch a new active
                    session with your current code, or <strong>Reset to Baseline</strong>{' '}
                    to start fresh.
                  </p>
                </div>
              ) : (
                <p className="muted">
                  No submission recorded in this session yet. Click &ldquo;Submit&rdquo;
                  when ready to run public and hidden regression tests.
                </p>
              )}
            </div>
          )}

          {activeTab === 'history' && (
            <div className="console-panel">
              <div className="history-list">
                {executionHistory.length === 0 ? (
                  <p className="muted">No runs recorded in this session yet.</p>
                ) : (
                  executionHistory.map((entry) => {
                    const isSelected = entry.id === activeHistoryId;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className={`history-item ${isSelected ? 'active' : ''}`}
                        onClick={() => onSelectHistoryEntry(entry)}
                      >
                        <span className="history-item-left">
                          <span
                            className={`pill ${getExecutionStatusPillClass(entry.response.status)}`}
                          >
                            {entry.response.status}
                          </span>
                          <strong>
                            {entry.mode === 'HIDDEN_SUBMIT'
                              ? 'Submit (Public + Hidden)'
                              : 'Public Run'}
                          </strong>
                          <span className="mono-subtle">
                            {entry.response.passedCount} passed ·{' '}
                            {entry.response.failedCount} failed
                          </span>
                        </span>
                        <span className="mono-subtle">
                          {formatEntryTime(entry.timestamp)} ·{' '}
                          {formatMemoryKb(entry.response.peakMemoryKb)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
