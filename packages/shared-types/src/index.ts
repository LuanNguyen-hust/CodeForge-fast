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

export type TelemetryEventSource = 'CLIENT' | 'SERVER';

export type TelemetryClientEventType =
  | 'FILE_FOCUS'
  | 'EDIT_BURST'
  | 'SESSION_LIFECYCLE';

export type TelemetryServerEventType =
  | 'TEST_EXECUTION'
  | 'GIT_CHECKPOINT'
  | 'SUBMISSION_BARRIER';

export type TelemetryEventType =
  | TelemetryClientEventType
  | TelemetryServerEventType
  | 'CHAT_INTERACTION';

export interface FileFocusPayload {
  filePath: string;
  prevFilePath?: string | null;
  dwellMs?: number;
  viewMode?: 'code' | 'diff';
}

export interface EditBurstPayload {
  filePath: string;
  linesAdded: number;
  linesRemoved: number;
  maxPasteChunkChars: number;
  editCount: number;
  durationMs: number;
}

export interface SessionLifecyclePayload {
  state: 'ACTIVE' | 'HIDDEN' | 'IDLE' | 'RESUMED';
  activeDurationMs?: number;
  reason?: string;
}

export interface TestExecutionTelemetryPayload {
  mode: ExecutionMode;
  status: ExecutionStatus;
  exitCode: number;
  passedCount: number;
  failedCount: number;
  publicPassedCount?: number;
  hiddenPassedCount?: number;
  peakMemoryKb: number;
  cpuTimeUs: number;
  durationMs: number;
  diffHash?: string;
  modifiedFunctions?: string[];
  complexityDelta?: number;
  bannedViolations?: string[];
}

export interface GitCheckpointTelemetryPayload {
  checkpointId: string;
  checkpointIndex: number;
  label: string;
  diffHash: string;
  patchBytes: number;
  filesTouched: string[];
  locDelta: number;
  publicTestsPassed: number | null;
  publicTestsFailed: number | null;
  isUserSaved: boolean;
}

export interface SubmissionBarrierPayload {
  expectedClientSeqId: number;
  flushedClientSeqId: number;
  barrierSatisfied: boolean;
  waitMs: number;
  mode: SessionMode;
  telemetryIncomplete: boolean;
}

export interface ClientTelemetryEventInput {
  seqId: number;
  eventType: TelemetryClientEventType;
  clientTs: string;
  payload: Record<string, unknown>;
}

export interface TelemetryIngestRequest {
  sessionId: string;
  events: ClientTelemetryEventInput[];
}

export interface TelemetryIngestResponse {
  accepted: number;
  sessionId: string;
  highestSeqId: number;
  receivedAt: string;
}

export interface TelemetryEventRecord {
  id: string;
  sessionId: string;
  source: TelemetryEventSource;
  seqId: number;
  eventType: TelemetryEventType;
  clientTs: string;
  receivedAt: string;
  clockSkewMs: number | null;
  payload: Record<string, unknown>;
}

export interface SessionTelemetryResponse {
  sessionId: string;
  lastFlushedSeqId: number;
  events: TelemetryEventRecord[];
}

export interface TelemetryBarrierStatus {
  expectedClientSeqId: number;
  flushedClientSeqId: number;
  satisfied: boolean;
  waitMs: number;
  telemetryIncomplete: boolean;
}

export interface TelemetryPolicy {
  mode: SessionMode;
  maxBatchSize: number;
  maxBatchBytes: number;
  dirtyFlushIntervalMs: number | null;
  flushOnVisibilityHidden: boolean;
  immediatePasteFlushChars: number | null;
  submissionBarrierTimeoutMs: number;
  strictBarrierCheck: boolean;
  clockSkewFlagThresholdMs: number | null;
}

export const TELEMETRY_POLICIES: Record<SessionMode, TelemetryPolicy> = {
  B2C_TRAIN: {
    mode: 'B2C_TRAIN',
    maxBatchSize: 20,
    maxBatchBytes: 32_768,
    dirtyFlushIntervalMs: null,
    flushOnVisibilityHidden: true,
    immediatePasteFlushChars: null,
    submissionBarrierTimeoutMs: 1_500,
    strictBarrierCheck: false,
    clockSkewFlagThresholdMs: null,
  },
  B2B_OA: {
    mode: 'B2B_OA',
    maxBatchSize: 15,
    maxBatchBytes: 32_768,
    dirtyFlushIntervalMs: 30_000,
    flushOnVisibilityHidden: true,
    immediatePasteFlushChars: 120,
    submissionBarrierTimeoutMs: 3_000,
    strictBarrierCheck: true,
    clockSkewFlagThresholdMs: 60_000,
  },
};

export function getTelemetryPolicy(mode: SessionMode): TelemetryPolicy {
  return TELEMETRY_POLICIES[mode];
}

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

export const MAX_SESSION_CHECKPOINTS = 10;
export const MAX_CHECKPOINT_LABEL_LENGTH = 80;

export interface SessionCheckpointRecord {
  id: string;
  sessionId: string;
  checkpointIndex: number;
  label: string;
  gitPatch: string;
  diffHash: string;
  patchBytes: number;
  filesTouched: string[];
  locDelta: number;
  publicTestsPassed: number | null;
  publicTestsFailed: number | null;
  createdAt: string;
}

export interface CreateCheckpointRequest {
  label?: string;
  gitPatch?: string;
}

export interface ListCheckpointsResponse {
  sessionId: string;
  maxCheckpoints: number;
  checkpoints: SessionCheckpointRecord[];
}

export interface SubmitSolutionResponse {
  submission: SubmissionRecord;
  execution: ExecutionResponse;
  telemetryBarrier?: TelemetryBarrierStatus;
}
