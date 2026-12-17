'use client';

import Link from 'next/link';
import {
  MAX_SESSION_CHECKPOINTS,
  type ChallengeSummary,
  type SessionSummary,
} from '@codeforge/shared-types';
import {
  formatLanguageLabel,
  formatSyncStatusLabel,
  formatTimer,
  getDifficultyPillClass,
} from '../../lib/formatters';
import type { PatchSyncStatus } from '../../lib/patch-sync-scheduler';
import type { DiffStats } from '../../lib/unified-diff';
import { ThemeToggleButton } from '../ThemeToggleButton';

export interface WorkspaceHeaderProps {
  challenge: ChallengeSummary | null;
  slug: string;
  session: SessionSummary | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  oaSecondsRemaining: number | null;
  syncStatus: PatchSyncStatus;
  diffStats: DiffStats;
  editorViewMode: 'code' | 'diff';
  onSetEditorViewMode: (mode: 'code' | 'diff') => void;
  executionPhase: 'idle' | 'running' | 'submitting';
  canRun: boolean;
  canSubmit: boolean;
  onRunTests: () => void;
  onOpenSubmitModal: () => void;
  coachSlotOpen: boolean;
  onToggleCoachSlot: () => void;
  checkpointCount?: number;
  maxCheckpoints?: number;
  checkpointsOpen?: boolean;
  onToggleCheckpoints?: () => void;
}

export function WorkspaceHeader({
  challenge,
  slug,
  session,
  sidebarOpen,
  onToggleSidebar,
  oaSecondsRemaining,
  syncStatus,
  diffStats,
  editorViewMode,
  onSetEditorViewMode,
  executionPhase,
  canRun,
  canSubmit,
  onRunTests,
  onOpenSubmitModal,
  coachSlotOpen,
  onToggleCoachSlot,
  checkpointCount = 0,
  maxCheckpoints = MAX_SESSION_CHECKPOINTS,
  checkpointsOpen = false,
  onToggleCheckpoints,
}: WorkspaceHeaderProps) {
  const displaySlug = challenge?.slug ?? slug;
  const isOaMode = session?.mode === 'B2B_OA';
  const isSubmitted = Boolean(session && session.status !== 'ACTIVE');

  return (
    <header className="ide-header">
      <div className="ide-header-left">
        <Link href="/" className="ghost-btn" title="Return to Challenge Catalog">
          ← Catalog
        </Link>
        <span className="header-divider" aria-hidden="true" />
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleSidebar}
          title="Toggle Sidebar (Ctrl+B)"
          aria-label="Toggle sidebar"
          aria-expanded={sidebarOpen}
        >
          ◧
        </button>
        <div className="challenge-crumb">
          <span className="mono-slug">{displaySlug}</span>
          {challenge && (
            <>
              <span className={`pill ${getDifficultyPillClass(challenge.difficulty)}`}>
                {challenge.difficulty}
              </span>
              <span className="pill pill-neutral">
                {formatLanguageLabel(challenge.language)}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="ide-header-center">
        {isOaMode && oaSecondsRemaining !== null && (
          <div className="oa-timer" title="B2B OA Remaining Time">
            <span className="timer-dot" aria-hidden="true" />
            <span>{formatTimer(oaSecondsRemaining)}</span>
          </div>
        )}

        <div
          className={`sync-pill sync-${syncStatus}`}
          role="status"
          aria-live="polite"
        >
          <span className="sync-dot" aria-hidden="true" />
          <span>{formatSyncStatusLabel(syncStatus, diffStats.patchBytes)}</span>
        </div>

        <div className="segmented segmented-compact" role="group" aria-label="Editor View Mode">
          <button
            type="button"
            className={`seg-btn ${editorViewMode === 'code' ? 'active' : ''}`}
            aria-pressed={editorViewMode === 'code'}
            onClick={() => onSetEditorViewMode('code')}
          >
            Code
          </button>
          <button
            type="button"
            className={`seg-btn ${editorViewMode === 'diff' ? 'active' : ''}`}
            aria-pressed={editorViewMode === 'diff'}
            onClick={() => onSetEditorViewMode('diff')}
          >
            Diff{' '}
            {diffStats.modifiedFileCount > 0 && (
              <span className="count-badge">{diffStats.modifiedFileCount}</span>
            )}
          </button>
        </div>
      </div>

      <div className="ide-header-right">
        {isSubmitted && <span className="pill pill-neutral">SUBMITTED</span>}

        <ThemeToggleButton />

        <button
          type="button"
          className={`btn btn-secondary ${checkpointsOpen ? 'btn-active' : ''}`}
          aria-expanded={checkpointsOpen}
          aria-haspopup="dialog"
          onClick={onToggleCheckpoints}
          title="Session Checkpoints"
        >
          Checkpoints ({checkpointCount}/{maxCheckpoints})
        </button>

        <button
          type="button"
          className="btn btn-secondary"
          disabled={!canRun}
          onClick={onRunTests}
          title="Run Public Tests (Ctrl/Cmd + Enter)"
        >
          {executionPhase === 'running' && (
            <span className="btn-spinner" aria-hidden="true" />
          )}
          <span className="btn-label">
            {executionPhase === 'running' ? 'Running…' : '▶ Run Tests'}
          </span>
        </button>

        <button
          type="button"
          className="btn btn-submit"
          disabled={!canSubmit}
          onClick={onOpenSubmitModal}
        >
          {executionPhase === 'submitting' && (
            <span className="btn-spinner" aria-hidden="true" />
          )}
          <span className="btn-label">
            {executionPhase === 'submitting' ? 'Submitting…' : 'Submit'}
          </span>
        </button>

        <button
          type="button"
          className="icon-btn coach-slot-btn"
          onClick={onToggleCoachSlot}
          title="Phase 2: Socratic AI Coach Slot"
          aria-label="Toggle Socratic Coach slot"
          aria-expanded={coachSlotOpen}
        >
          ◨
        </button>
      </div>
    </header>
  );
}
