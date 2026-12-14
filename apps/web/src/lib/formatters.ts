import { ExecutionStatus } from '@codeforge/shared-types';
import type { PatchSyncStatus } from './patch-sync-scheduler';

export function formatLanguageLabel(lang: string): string {
  const norm = lang.trim().toLowerCase();
  if (norm === 'python') return 'Python';
  if (norm === 'cpp' || norm === 'c++') return 'C++20';
  if (norm === 'typescript') return 'TypeScript';
  if (norm === 'javascript') return 'JavaScript';
  if (!norm) return 'Plain Text';
  return norm.charAt(0).toUpperCase() + norm.slice(1);
}

export function formatFileLanguage(filePath: string | null): string {
  if (!filePath) return 'Plain Text';
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.py') || lower.endsWith('.pyw')) return 'Python';
  if (
    lower.endsWith('.cpp') ||
    lower.endsWith('.cc') ||
    lower.endsWith('.cxx') ||
    lower.endsWith('.hpp') ||
    lower.endsWith('.hh') ||
    lower.endsWith('.hxx') ||
    lower.endsWith('.h')
  ) {
    return 'C++20';
  }
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'TypeScript';
  if (lower.endsWith('.js') || lower.endsWith('.jsx')) return 'JavaScript';
  if (lower.endsWith('.toml')) return 'TOML';
  if (lower.endsWith('cmakelists.txt') || lower.endsWith('.cmake')) return 'CMake';
  if (lower.endsWith('.json')) return 'JSON';
  if (lower.endsWith('.md')) return 'Markdown';
  return 'Plain Text';
}

export function getDifficultyPillClass(difficulty: string): string {
  const norm = difficulty.trim().toUpperCase();
  if (norm === 'EASY') return 'pill-easy';
  if (norm === 'HARD') return 'pill-hard';
  if (norm === 'STAFF') return 'pill-staff';
  return 'pill-medium';
}

export function getExecutionStatusPillClass(status: ExecutionStatus): string {
  if (status === ExecutionStatus.PASSED) return 'pill-pass';
  if (status === ExecutionStatus.TIME_LIMIT_EXCEEDED) return 'pill-warn';
  return 'pill-fail';
}

export function formatMemoryKb(kb: number): string {
  if (!Number.isFinite(kb) || kb <= 0) return '—';
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function formatCpuUs(us: number): string {
  if (!Number.isFinite(us) || us <= 0) return '—';
  if (us >= 1_000_000) return `${(us / 1_000_000).toFixed(2)} s`;
  return `${(us / 1000).toFixed(0)} ms`;
}

export function formatTimer(seconds: number): string {
  const clamped = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatSyncStatusLabel(status: PatchSyncStatus, patchBytes: number): string {
  if (status === 'idle') return 'Synced · Baseline';
  if (status === 'pending') return 'Unsaved edits…';
  if (status === 'syncing') return 'Syncing patch…';
  if (status === 'synced') {
    return patchBytes > 0 ? `Synced · ${patchBytes} B` : 'Synced · Baseline';
  }
  return 'Sync failed — retry on Run';
}

export function formatSignedDelta(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '0';
  return value > 0 ? `+${value}` : String(value);
}

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'context';

export function classifyDiffLine(line: string): DiffLineKind {
  if (
    line.startsWith('+++ ') ||
    line.startsWith('--- ') ||
    line.startsWith('diff --git ')
  ) {
    return 'meta';
  }
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'context';
}
