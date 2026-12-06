import type { ChallengeSummary } from '@codeforge/shared-types';
import { formatLanguageLabel } from './formatters';

export interface ChallengeBrief {
  summary: string;
  observedSymptoms: string[];
  constraints: string[];
  estimatedMinutes: number;
  symptomPreview: string;
}

const AUTHORED_CHALLENGE_BRIEFS: Readonly<Record<string, ChallengeBrief>> = {
  'py-order-leak': {
    estimatedMinutes: 35,
    symptomPreview:
      'Concurrent validation failures exhaust the 5-slot async connection pool and cause checkout requests to time out.',
    summary:
      'Under concurrent traffic spikes, orders with invalid amounts (<= 0) cause subsequent valid orders to fail with TimeoutError: Connection pool exhausted.',
    observedSymptoms: [
      'Single valid orders succeed (public_tests/test_order_flow.py passes on baseline).',
      'Under 20 concurrent mixed valid/invalid orders, requests stall waiting on ConnectionPool.acquire(timeout=0.2).',
      'Pool capacity is fixed at 5 concurrent leases; active_leases never drops back to 0 after rejected orders.',
    ],
    constraints: [
      'Do not increase ConnectionPool.max_connections to mask the bug.',
      'Preserve OrderService.process_order(self, order: Order) -> bool signature and return semantics.',
      'Avoid banned shell/eval calls (os.system, subprocess.Popen, eval).',
    ],
  },
  'cpp-lock-order-deadlock': {
    estimatedMinutes: 45,
    symptomPreview:
      'Bidirectional account transfers deadlock under high contention due to inconsistent mutex acquisition ordering.',
    summary:
      'Concurrent transfers between account pairs A -> B and B -> A occasionally hang until the cgroup wall-clock timeout kills the test harness.',
    observedSymptoms: [
      'Single-threaded unit transfers pass consistently.',
      'Stress tests spawning 16 threads transferring in opposite directions freeze indefinitely.',
    ],
    constraints: [
      'Maintain strict per-account locking granularity (no single global mutex).',
      'Do not modify CMakeLists.txt or hidden_tests/.',
    ],
  },
};

const DEFAULT_MINUTES_BY_DIFFICULTY: Readonly<Record<string, number>> = {
  EASY: 15,
  MEDIUM: 25,
  HARD: 35,
  STAFF: 45,
};

export function getChallengePresentation(challenge: ChallengeSummary): ChallengeBrief {
  const authored = AUTHORED_CHALLENGE_BRIEFS[challenge.slug];
  if (authored) {
    return authored;
  }

  const languageLabel = formatLanguageLabel(challenge.language);
  const estimatedMinutes = DEFAULT_MINUTES_BY_DIFFICULTY[challenge.difficulty] ?? 30;
  const protectedLabel =
    challenge.bannedPaths.length > 0 ? challenge.bannedPaths.join(', ') : 'hidden_tests/';

  return {
    estimatedMinutes,
    symptomPreview: `Multi-file ${languageLabel} debugging challenge (${challenge.difficulty}). Isolate the root cause across modules and pass public + hidden gates.`,
    summary: `${challenge.title}. Inspect the repository modules, reproduce the failure with public tests, and submit a clean fix that passes hidden regression checks.`,
    observedSymptoms: [
      'Baseline repository passes basic smoke tests or fails under edge-case / concurrent execution.',
      'Hidden regression tests execute under strict cgroups v2 memory, CPU, and PID caps.',
    ],
    constraints: [
      `Do not modify protected paths (${protectedLabel}).`,
      'Keep public interfaces compatible and avoid banned system/eval symbols.',
    ],
  };
}
