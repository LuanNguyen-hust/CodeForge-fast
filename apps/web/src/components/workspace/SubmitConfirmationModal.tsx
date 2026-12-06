'use client';

import type { DiffStats } from '../../lib/unified-diff';
import type { WorkspaceFileBuffer } from '../../store/workspace-store';

export interface SubmitConfirmationModalProps {
  open: boolean;
  diffStats: DiffStats;
  dirtyFiles: readonly WorkspaceFileBuffer[];
  onCancel: () => void;
  onConfirm: () => void;
}

export function SubmitConfirmationModal({
  open,
  diffStats,
  dirtyFiles,
  onCancel,
  onConfirm,
}: SubmitConfirmationModalProps) {
  if (!open) {
    return null;
  }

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
          <div className="modal-summary-box">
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
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-submit" onClick={onConfirm}>
            Confirm Submit
          </button>
        </div>
      </div>
    </div>
  );
}
