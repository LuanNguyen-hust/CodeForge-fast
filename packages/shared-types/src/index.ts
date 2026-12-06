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

export type ChallengeDifficulty = 'MEDIUM' | 'HARD' | 'STAFF';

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
  astSummary?: AstDiffSummary;
}

export type TelemetryEventType =
  | 'FILE_FOCUS'
  | 'GIT_CHECKPOINT'
  | 'TEST_EXECUTION'
  | 'CHAT_INTERACTION'
  | 'SUBMISSION_BARRIER';

export interface ChallengeSummary {
  id: string;
  slug: string;
  title: string;
  difficulty: ChallengeDifficulty;
  language: string;
  bannedPaths: string[];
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
  submittedAt: string | null;
  currentPatch?: string;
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
