export enum ExecutionStatus {
  PASSED = 'PASSED',
  FAILED = 'FAILED',
  COMPILE_ERROR = 'COMPILE_ERROR',
  AST_VIOLATION = 'AST_VIOLATION',
  RUNTIME_ERROR = 'RUNTIME_ERROR',
  TIME_LIMIT_EXCEEDED = 'TIME_LIMIT_EXCEEDED',
  MEMORY_LIMIT_EXCEEDED = 'MEMORY_LIMIT_EXCEEDED',
  SERVER_FAILURE = 'SERVER_FAILURE',
}

export type ExecutionMode = 'PUBLIC_RUN' | 'HIDDEN_SUBMIT';

export type ChallengeDifficulty = 'EASY' | 'MEDIUM' | 'HARD' | 'STAFF';

export type SessionMode = 'B2C_TRAIN' | 'B2B_OA';

export type SessionStatus = 'ACTIVE' | 'SUBMITTED' | 'GRADED';

export interface AstDiffSummary {
  modifiedFunctions: string[];
  modifiedClasses: string[];
  complexityDelta: number;
  locDelta?: number;
  bannedViolations: string[];
  sanitizedDiff: string;
}

export interface ExecutionRequest {
  challengeId: string;
  sessionId: string;
  gitPatch: string;
  executionMode: ExecutionMode;
  bannedPaths?: string[];
  bannedSymbols?: string[];
  timeoutMs?: number;
}

export interface ExecutionResponse {
  status: ExecutionStatus;
  exitCode: number;
  stdout: string;
  stderr: string;
  outputTruncated: boolean;
  peakMemoryKb: number;
  cpuTimeUs: number;
  passedCount: number;
  failedCount: number;
  publicPassedCount?: number;
  publicFailedCount?: number;
  hiddenPassedCount?: number;
  hiddenFailedCount?: number;
  astSummary?: AstDiffSummary;
}

export type TelemetryEventType =
  | 'FILE_FOCUS'
  | 'GIT_CHECKPOINT'
  | 'TEST_EXECUTION'
  | 'CHAT_INTERACTION'
  | 'SUBMISSION_BARRIER';

export interface ChallengeBrief {
  summary: string;
  symptomPreview: string;
  observedSymptoms: string[];
  constraints: string[];
  estimatedMinutes: number;
}

export interface ChallengeCalibration {
  d1_diagnostic_distance: 1 | 2 | 3 | 4;
  d2_state_complexity: 1 | 2 | 3 | 4;
  d3_constraint_tension: 1 | 2 | 3 | 4;
  d4_solution_openness: 1 | 2 | 3 | 4;
  total_difficulty_score: number;
  derived_tier: ChallengeDifficulty;
  expert_baseline_minutes: number;
  target_minutes: number;
}

export interface ChallengeInvariant {
  id: string;
  description: string;
  verified_by_tests: string[];
}

export interface ChallengeSolutionPath {
  name: string;
  summary: string;
  tradeoffs: string;
  acceptable_for_full_credit: boolean;
}

export type AntiPatternEnforcementGate =
  | 'GATE_1_HIDDEN_TEST'
  | 'GATE_2_AST'
  | 'GATE_3_LLM_JUDGE';

export interface ChallengeAntiPattern {
  pattern: string;
  why_harmful: string;
  enforced_by: AntiPatternEnforcementGate;
  test_or_rule_ref: string;
}

export interface ChallengeSocraticHints {
  tier_1_symptom: string;
  tier_2_localization: string;
  tier_3_mechanism: string;
}

export interface ChallengeTradeoffProbe {
  trigger_condition: string;
  question: string;
  strong_answer_signals: string[];
}

export interface ChallengeRubricV2 {
  schema_version: '2.0';
  calibration: ChallengeCalibration;
  competencies: string[];
  key_files: string[];
  causal_chain: string[];
  root_cause: string;
  invariants: ChallengeInvariant[];
  valid_solution_paths: ChallengeSolutionPath[];
  anti_patterns: ChallengeAntiPattern[];
  socratic_hints: ChallengeSocraticHints;
  b2b_tradeoff_probes: ChallengeTradeoffProbe[];
}

export interface ChallengeSummary {
  id: string;
  slug: string;
  title: string;
  difficulty: ChallengeDifficulty;
  language: string;
  bannedPaths: string[];
  brief?: ChallengeBrief | null;
  createdAt: string;
}

export interface ChallengeFile {
  path: string;
  content: string;
  readOnly: boolean;
}

export interface ChallengeDetail extends ChallengeSummary {
  files: ChallengeFile[];
}

export interface SessionSummary {
  id: string;
  userId: string;
  challengeId: string;
  challengeSlug: string;
  mode: SessionMode;
  oaAssessmentId: string | null;
  status: SessionStatus;
  lastFlushedSeqId: number;
  startedAt: string;
  expiresAt?: string | null;
  serverNow?: string;
  submittedAt: string | null;
  currentPatch?: string;
  latestSubmission?: SubmissionRecord | null;
}

export interface SubmissionRecord {
  id: string;
  sessionId: string;
  executionStatus: ExecutionStatus;
  deterministicPass: boolean;
  publicTestsPassed: number;
  hiddenTestsPassed: number;
  peakMemoryKb: number;
  cpuTimeUs: number;
  astDiffSummary: AstDiffSummary;
  createdAt: string;
}

export interface SubmitSolutionResponse {
  submission: SubmissionRecord;
  execution: ExecutionResponse;
}
