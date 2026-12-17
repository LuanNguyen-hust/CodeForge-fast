'use client';

import { useMemo, useState } from 'react';
import {
  MAX_CHECKPOINT_LABEL_LENGTH,
  type SessionCheckpointRecord,
} from '@codeforge/shared-types';
import { classifyDiffLine, formatSignedDelta } from '../../lib/formatters';
import {
  applyUnifiedPatchToBuffers,
  generateUnifiedDiff,
} from '../../lib/unified-diff';
import type { WorkspaceFileBuffer } from '../../store/workspace-store';

export interface CheckpointsPopoverProps {
  open: boolean;
  checkpoints: readonly SessionCheckpointRecord[];
  maxCheckpoints: number;
  checkpointsLoading: boolean;
  checkpointSaving: boolean;
  checkpointError: string | null;
  files: Record<string, WorkspaceFileBuffer>;
  fileOrder: readonly string[];
  canEdit: boolean;
  canSubmit: boolean;
  isSubmitted: boolean;
  executionPhase: 'idle' | 'running' | 'submitting';
  onClose: () => void;
  onSaveCheckpoint: (label?: string) => Promise<SessionCheckpointRecord | null>;
  onRestoreCheckpoint: (checkpointId: string) => boolean;
  onSelectForSubmit: (checkpointId: string) => void;
  onClearError: () => void;
}

function formatCheckpointTime(iso: string): string {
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

function computeDiffVsCurrent(
  files: Record<string, WorkspaceFileBuffer>,
  fileOrder: readonly string[],
  checkpoint: SessionCheckpointRecord
): { diffText: string; failedPaths: string[] } {
  const baselineFiles = fileOrder.map((path) => ({
    path,
    content: files[path].originalContent,
  }));
  const rehydrated = applyUnifiedPatchToBuffers(baselineFiles, checkpoint.gitPatch);
  if (rehydrated.failedPaths.length > 0) {
    return { diffText: '', failedPaths: rehydrated.failedPaths };
  }
  const diffText = generateUnifiedDiff(
    fileOrder.map((path) => ({
      path,
      originalContent: rehydrated.files[path] ?? files[path].originalContent,
      content: files[path].content,
    }))
  );
  return { diffText, failedPaths: [] };
}

function renderColoredDiffLines(diffText: string) {
  const lines = diffText.split('\n');
  return lines.map((line, idx) => {
    const kind = classifyDiffLine(line);
    const suffix = idx < lines.length - 1 ? '\n' : '';
    const className =
      kind === 'meta'
        ? 'diff-line-meta'
        : kind === 'hunk'
          ? 'diff-line-hunk'
          : kind === 'add'
            ? 'diff-line-add'
            : kind === 'del'
              ? 'diff-line-del'
              : undefined;
    return (
      <span key={idx} className={className}>
        {line}
        {suffix}
      </span>
    );
  });
}

export function CheckpointsPopover({
  open,
  checkpoints,
  maxCheckpoints,
  checkpointsLoading,
  checkpointSaving,
  checkpointError,
  files,
  fileOrder,
  canEdit,
  canSubmit,
  isSubmitted,
  executionPhase,
  onClose,
  onSaveCheckpoint,
  onRestoreCheckpoint,
  onSelectForSubmit,
  onClearError,
}: CheckpointsPopoverProps) {
  const [label, setLabel] = useState('');
  const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);

  const orderedCheckpoints = useMemo(
    () => [...checkpoints].sort((a, b) => b.checkpointIndex - a.checkpointIndex),
    [checkpoints]
  );

  const expandedDiff = useMemo(() => {
    if (!expandedDiffId) return null;
    const target = checkpoints.find((cp) => cp.id === expandedDiffId);
    if (!target) return null;
    return computeDiffVsCurrent(files, fileOrder, target);
  }, [checkpoints, expandedDiffId, fileOrder, files]);

  if (!open) {
    return null;
  }

  const quotaReached = checkpoints.length >= maxCheckpoints;
  const saveDisabled =
    checkpointSaving ||
    quotaReached ||
    executionPhase === 'submitting' ||
    !canEdit;

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await onSaveCheckpoint(label);
    if (created) {
      setLabel('');
    }
  };

  return (
    <section
      className="checkpoints-popover"
      role="dialog"
      aria-label="Session checkpoints"
    >
      <div className="checkpoints-popover-header">
        <div className="checkpoints-popover-title">
          <h3>Session Checkpoints</h3>
          <span className="pill pill-neutral">
            {checkpoints.length} / {maxCheckpoints}
          </span>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close checkpoints"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      {checkpointError && (
        <div className="alert-banner alert-danger checkpoints-alert" role="alert">
          <div className="alert-content">
            <strong>Checkpoint Error</strong>
            <span>{checkpointError}</span>
          </div>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={onClearError}
          >
            Dismiss
          </button>
        </div>
      )}

      {!isSubmitted && (
        <form className="checkpoint-form" onSubmit={handleSubmitForm}>
          <input
            type="text"
            className="checkpoint-label-input"
            aria-label="Checkpoint label"
            maxLength={MAX_CHECKPOINT_LABEL_LENGTH}
            placeholder="Optional label (e.g., fix pool leak)"
            value={label}
            disabled={saveDisabled}
            onChange={(e) => setLabel(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-secondary btn-sm checkpoint-save-btn"
            disabled={saveDisabled}
          >
            {checkpointSaving && <span className="btn-spinner" aria-hidden="true" />}
            <span>
              {checkpointSaving
                ? 'Saving…'
                : `Save Checkpoint (${checkpoints.length}/${maxCheckpoints})`}
            </span>
          </button>
        </form>
      )}

      <div className="checkpoint-list">
        {checkpointsLoading && checkpoints.length === 0 ? (
          <div className="checkpoint-empty muted">Loading checkpoints…</div>
        ) : orderedCheckpoints.length === 0 ? (
          <div className="checkpoint-empty muted">
            No checkpoints saved yet. Save a snapshot before attempting risky refactors.
          </div>
        ) : (
          orderedCheckpoints.map((cp) => {
            const isDiffExpanded = expandedDiffId === cp.id;
            const hasPublicResult = cp.publicTestsPassed !== null;
            const failedCount = cp.publicTestsFailed ?? 0;

            return (
              <div key={cp.id} className="checkpoint-item">
                <div className="checkpoint-item-top">
                  <div className="checkpoint-item-title">
                    <span className="checkpoint-index">#{cp.checkpointIndex}</span>
                    <span className="checkpoint-label">{cp.label}</span>
                  </div>
                  {hasPublicResult ? (
                    failedCount > 0 ? (
                      <span className="pill pill-fail">
                        {cp.publicTestsPassed} passed / {failedCount} failed
                      </span>
                    ) : (
                      <span className="pill pill-pass">
                        {cp.publicTestsPassed} passed
                      </span>
                    )
                  ) : (
                    <span className="pill pill-neutral">Untested</span>
                  )}
                </div>

                <div className="checkpoint-item-meta">
                  <span className="code-chip" title={`Diff SHA-256: ${cp.diffHash}`}>
                    {cp.diffHash.slice(0, 7)}
                  </span>
                  <span className="muted">
                    {cp.filesTouched.length} file{cp.filesTouched.length === 1 ? '' : 's'}
                  </span>
                  <span className={cp.locDelta >= 0 ? 'stat-add' : 'stat-del'}>
                    {formatSignedDelta(cp.locDelta)}
                  </span>
                  <span className="muted">{formatCheckpointTime(cp.createdAt)}</span>
                </div>

                <div className="checkpoint-item-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-neutral"
                    aria-expanded={isDiffExpanded}
                    onClick={() =>
                      setExpandedDiffId((prev) => (prev === cp.id ? null : cp.id))
                    }
                  >
                    Diff vs Current
                  </button>
                  {canEdit && executionPhase === 'idle' && !isSubmitted && (
                    <button
                      type="button"
                      className="btn btn-xs btn-secondary"
                      onClick={() => onRestoreCheckpoint(cp.id)}
                    >
                      Restore
                    </button>
                  )}
                  {canSubmit && !isSubmitted && (
                    <button
                      type="button"
                      className="btn btn-xs btn-secondary"
                      onClick={() => onSelectForSubmit(cp.id)}
                    >
                      Select for Submit
                    </button>
                  )}
                </div>

                {isDiffExpanded && expandedDiff && (
                  <div className="checkpoint-diff-wrap">
                    {expandedDiff.failedPaths.length > 0 ? (
                      <div className="checkpoint-diff-empty muted">
                        Unable to compute diff for: {expandedDiff.failedPaths.join(', ')}
                      </div>
                    ) : expandedDiff.diffText.length === 0 ? (
                      <div className="checkpoint-diff-empty muted">
                        Identical to current workspace
                      </div>
                    ) : (
                      <pre className="checkpoint-diff-preview">
                        {renderColoredDiffLines(expandedDiff.diffText)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
