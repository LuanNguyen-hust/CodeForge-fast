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

export interface AstDiffSummary {
  modifiedFunctions: string[];
  modifiedClasses: string[];
  complexityDelta: number;
  bannedViolations: string[];
  sanitizedDiff: string;
}

export interface ExecutionRequest {
  challengeId: string;
  sessionId: string;
  gitPatch: string;
  executionMode: ExecutionMode;
  bannedPaths?: string[];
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
