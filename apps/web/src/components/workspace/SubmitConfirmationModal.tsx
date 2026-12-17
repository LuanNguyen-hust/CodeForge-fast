'use client';

import type { SessionCheckpointRecord } from '@codeforge/shared-types';
import { formatSignedDelta } from '../../lib/formatters';
import type { DiffStats } from '../../lib/unified-diff';
import type { WorkspaceFileBuffer } from '../../store/workspace-store';

export interface SubmitConfirmationModalProps {
  open: boolean;
  diffStats: DiffStats;
  dirtyFiles: readonly WorkspaceFileBuffer[];
  checkpoints?: readonly SessionCheckpointRecord[];
  selectedCheckpointId?: string | null;
  onSelectCheckpointId?: (checkpointId: string | null) => void;
  onCancel: () => void;
  onConfirm: (checkpointId?: string | null) => void;
}

function formatCheckpointOptionLabel(cp: SessionCheckpointRecord): string {
  const testTag =
    cp.publicTestsPassed !== null
      ? (cp.publicTestsFailed ?? 0) > 0
        ? ` (${cp.publicTestsPassed} passed, ${cp.publicTestsFailed} failed)`
        : ` (${cp.publicTestsPassed} passed)`
      : ' (Untested)';
  return `#${cp.checkpointIndex} — ${cp.label}${testTag}`;
}

export function SubmitConfirmationModal({
  open,
  diffStats,
  dirtyFiles,
  checkpoints,
  selectedCheckpointId = null,
  onSelectCheckpointId,
  onCancel,
  onConfirm,
}: SubmitConfirmationModalProps) {
  if (!open) {
    return null;
  }

  const orderedCheckpoints = checkpoints
    ? [...checkpoints].sort((a, b) => a.checkpointIndex - b.checkpointIndex)
    : [];
  const selectedCheckpoint =
    selectedCheckpointId && orderedCheckpoints.length > 0
      ? orderedCheckpoints.find((cp) => cp.id === selectedCheckpointId) ?? null
      : null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="submit-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 id="submit-modal-title">Submit Solution for Final Evaluation?</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close modal"
            onClick={onCancel}
          >
            ×
          </button>
        </div>
        <div className="modal-body">
          <p className="modal-desc">
            Submitting runs both <strong>public</strong> and{' '}
            <strong>hidden regression tests</strong> under strict cgroups v2 limits and
            permanently locks this session as read-only.
          </p>

          {orderedCheckpoints.length > 0 && (
            <div className="modal-target-field">
              <label htmlFor="submit-target-select" className="modal-target-label">
                Submission Target
              </label>
              <select
                id="submit-target-select"
                className="select-input modal-select"
                value={selectedCheckpoint?.id ?? ''}
                onChange={(e) => onSelectCheckpointId?.(e.target.value || null)}
              >
                <option value="">Current Workspace</option>
                {orderedCheckpoints.map((cp) => (
                  <option key={cp.id} value={cp.id}>
                    {formatCheckpointOptionLabel(cp)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="modal-summary-box">
            {selectedCheckpoint ? (
              <>
                <div className="modal-summary-row">
                  <span className="muted">Checkpoint Snapshot</span>
                  <strong>
                    #{selectedCheckpoint.checkpointIndex} — {selectedCheckpoint.label}
                  </strong>
                </div>
                <div className="modal-summary-row">
                  <span className="muted">Patch Summary</span>
                  <strong>
                    <span className="code-chip">
                      {selectedCheckpoint.diffHash.slice(0, 7)}
                    </span>{' '}
                    <span
                      className={
                        selectedCheckpoint.locDelta >= 0 ? 'stat-add' : 'stat-del'
                      }
                    >
                      {formatSignedDelta(selectedCheckpoint.locDelta)} LOC
                    </span>{' '}
                    across {selectedCheckpoint.filesTouched.length} file
                    {selectedCheckpoint.filesTouched.length === 1 ? '' : 's'} (
                    {selectedCheckpoint.patchBytes} B)
                  </strong>
                </div>
                <div className="chip-wrap">
                  {selectedCheckpoint.filesTouched.length > 0 ? (
                    selectedCheckpoint.filesTouched.map((filePath) => (
                      <span key={filePath} className="code-chip">
                        {filePath}
                      </span>
                    ))
                  ) : (
                    <span className="muted">
                      Baseline (0 modified files) in this checkpoint.
                    </span>
                  )}
                </div>
                <p className="modal-checkpoint-note muted">
                  Hidden tests will evaluate ONLY this single unified checkpoint patch.
                </p>
              </>
            ) : (
              <>
                <div className="modal-summary-row">
                  <span className="muted">Diff Summary</span>
                  <strong>
                    {diffStats.modifiedFileCount > 0 ? (
                      <>
                        <span className="stat-add">+{diffStats.linesAdded}</span>{' '}
                        <span className="stat-del">-{diffStats.linesRemoved}</span> across{' '}
                        {diffStats.modifiedFileCount} file
                        {diffStats.modifiedFileCount > 1 ? 's' : ''} ({diffStats.patchBytes} B)
                      </>
                    ) : (
                      'Baseline (0 modified files)'
                    )}
                  </strong>
                </div>
                <div className="chip-wrap">
                  {dirtyFiles.length > 0 ? (
                    dirtyFiles.map((file) => (
                      <span key={file.path} className="code-chip">
                        {file.path}
                      </span>
                    ))
                  ) : (
                    <span className="muted">
                      No files edited yet — hidden tests will run on baseline code.
                    </span>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-submit"
            onClick={() => onConfirm(selectedCheckpoint?.id ?? null)}
          >
            Confirm Submit
          </button>
        </div>
      </div>
    </div>
  );
}
