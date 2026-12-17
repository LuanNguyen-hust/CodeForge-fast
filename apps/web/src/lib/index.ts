export { loadWebConfig, type WebConfig } from './config';
export {
  ApiClientError,
  FetchCodeForgeApiClient,
  type CreateSessionRequest,
  type FetchApiClientOptions,
  type ICodeForgeApiClient,
  type SyncPatchResponse,
} from './api-client';
export {
  AUTH_TOKEN_STORAGE_KEY,
  createDefaultApiClient,
  DEV_USER_ID_STORAGE_KEY,
  resolveClientAuthHeaders,
} from './auth-headers';
export {
  classifyDiffLine,
  formatCpuUs,
  formatFileLanguage,
  formatLanguageLabel,
  formatMemoryKb,
  formatSignedDelta,
  formatSyncStatusLabel,
  formatTimer,
  getDifficultyPillClass,
  getExecutionStatusPillClass,
  type DiffLineKind,
} from './formatters';
export {
  getChallengePresentation,
  type ChallengeBrief,
} from './challenge-metadata';
export {
  CODEFORGE_DARK_THEME,
  CODEFORGE_DARK_THEME_NAME,
  CODEFORGE_DIFF_EDITOR_OPTIONS,
  CODEFORGE_EDITOR_OPTIONS,
  CODEFORGE_LIGHT_THEME,
  CODEFORGE_LIGHT_THEME_NAME,
  registerCodeForgeMonacoThemes,
  type IThemeDefinableMonaco,
} from './monaco-theme';
export {
  applyUnifiedPatchToBuffers,
  computeDiffStats,
  generateUnifiedDiff,
  type DiffFileInput,
  type DiffStats,
  type PatchApplicationResult,
} from './unified-diff';
export { buildFileTree, type FileTreeInput, type FileTreeNode } from './file-tree';
export {
  detectMonacoLanguage,
  MonacoModelManager,
  type IMonacoApi,
  type IMonacoDisposable,
  type IMonacoEditor,
  type IMonacoTextModel,
  type IMonacoUri,
  type WorkspaceModelFileInput,
} from './monaco-model-manager';
export {
  PatchSyncScheduler,
  type PatchSyncSchedulerOptions,
  type PatchSyncSnapshot,
  type PatchSyncStatus,
} from './patch-sync-scheduler';
export {
  TelemetryBatcher,
  type TelemetryBatcherOptions,
  type TelemetryBatcherSnapshot,
  type TelemetryStorage,
} from './telemetry-batcher';
