import type { ChallengeBrief, ChallengeSummary } from '@codeforge/shared-types';
import { formatLanguageLabel } from './formatters';

export type { ChallengeBrief };

const DEFAULT_MINUTES_BY_DIFFICULTY: Readonly<Record<string, number>> = {
  EASY: 15,
  MEDIUM: 25,
  HARD: 35,
  STAFF: 45,
};

export function getChallengePresentation(challenge: ChallengeSummary): ChallengeBrief {
  if (challenge.brief) {
    return challenge.brief;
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
