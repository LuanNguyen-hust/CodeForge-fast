import {
  getTelemetryPolicy,
  type ClientTelemetryEventInput,
  type EditBurstPayload,
  type FileFocusPayload,
  type SessionLifecyclePayload,
  type SessionMode,
  type TelemetryClientEventType,
  type TelemetryIngestRequest,
  type TelemetryIngestResponse,
  type TelemetryPolicy,
} from '@codeforge/shared-types';
import { ApiClientError } from './api-client';

const STORAGE_KEY_PREFIX = 'codeforge:telemetry:v1:';
const DEFAULT_EDIT_BURST_QUIET_MS = 8_000;
const DEFAULT_FILE_FOCUS_DEBOUNCE_MS = 1_500;
const DEFAULT_MAX_BUFFERED_EVENTS = 200;

const textEncoder = new TextEncoder();

export type TelemetryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface TelemetryBatcherSnapshot {
  sessionId: string | null;
  mode: SessionMode | null;
  pendingCount: number;
  nextSeqId: number;
  lastAckedSeqId: number;
  flushing: boolean;
  lastError: string | null;
}

export interface TelemetryBatcherOptions {
  sendBatch: (
    request: TelemetryIngestRequest,
    options?: { keepalive?: boolean }
  ) => Promise<TelemetryIngestResponse>;
  storage?: TelemetryStorage | null;
  now?: () => number;
  editBurstQuietMs?: number;
  fileFocusDebounceMs?: number;
  maxBufferedEvents?: number;
  onStateChange?: (snapshot: TelemetryBatcherSnapshot) => void;
}

interface PersistedTelemetryWal {
  nextSeqId: number;
  events: ClientTelemetryEventInput[];
}

interface PendingFocusRecord {
  filePath: string;
  prevFilePath: string | null;
  dwellMs: number;
  viewMode: 'code' | 'diff';
  scheduledAt: number;
}

interface EditBurstAccumulator {
  filePath: string;
  linesAdded: number;
  linesRemoved: number;
  editCount: number;
  maxPasteChunkChars: number;
  startedAt: number;
  lastEditedAt: number;
}

function resolveDefaultStorage(): TelemetryStorage | null {
  try {
    if (
      typeof window !== 'undefined' &&
      'localStorage' in window &&
      window.localStorage
    ) {
      return window.localStorage;
    }
  } catch {
    // Ignore SecurityError in restricted browser/iframe contexts.
  }
  return null;
}

function splitLinesForDiff(text: string): string[] {
  if (text.length === 0) return [];
  return text.split('\n');
}

function computeLineDelta(
  prevContent: string,
  nextContent: string
): { linesAdded: number; linesRemoved: number } {
  if (prevContent === nextContent) {
    return { linesAdded: 0, linesRemoved: 0 };
  }
  const prevLines = splitLinesForDiff(prevContent);
  const nextLines = splitLinesForDiff(nextContent);

  let prefix = 0;
  const minLen = Math.min(prevLines.length, nextLines.length);
  while (prefix < minLen && prevLines[prefix] === nextLines[prefix]) {
    prefix += 1;
  }

  let prevEnd = prevLines.length - 1;
  let nextEnd = nextLines.length - 1;
  while (
    prevEnd >= prefix &&
    nextEnd >= prefix &&
    prevLines[prevEnd] === nextLines[nextEnd]
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }

  return {
    linesRemoved: Math.max(0, prevEnd - prefix + 1),
    linesAdded: Math.max(0, nextEnd - prefix + 1),
  };
}

function isValidEventType(value: unknown): value is TelemetryClientEventType {
  return (
    value === 'FILE_FOCUS' ||
    value === 'EDIT_BURST' ||
    value === 'SESSION_LIFECYCLE'
  );
}

function parsePersistedWal(raw: string | null): PersistedTelemetryWal | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    const rawNextSeq = record.nextSeqId;
    const rawEvents = record.events;
    if (
      typeof rawNextSeq !== 'number' ||
      !Number.isFinite(rawNextSeq) ||
      rawNextSeq < 1
    ) {
      return null;
    }
    if (!Array.isArray(rawEvents)) {
      return null;
    }
    const events: ClientTelemetryEventInput[] = [];
    for (const item of rawEvents) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      if (
        typeof e.seqId === 'number' &&
        Number.isInteger(e.seqId) &&
        e.seqId > 0 &&
        isValidEventType(e.eventType) &&
        typeof e.clientTs === 'string' &&
        e.payload !== null &&
        typeof e.payload === 'object' &&
        !Array.isArray(e.payload)
      ) {
        events.push({
          seqId: e.seqId,
          eventType: e.eventType,
          clientTs: e.clientTs,
          payload: e.payload as Record<string, unknown>,
        });
      }
    }
    return {
      nextSeqId: Math.floor(rawNextSeq),
      events,
    };
  } catch {
    return null;
  }
}

function extractStatusCode(err: unknown): number {
  if (err instanceof ApiClientError) {
    return err.statusCode;
  }
  if (
    err &&
    typeof err === 'object' &&
    typeof (err as { statusCode?: unknown }).statusCode === 'number'
  ) {
    return (err as { statusCode: number }).statusCode;
  }
  return 0;
}

/**
 * Policy-driven, WAL-backed client telemetry batcher.
 *
 * Guarantees zero background polling in `B2C_TRAIN` (`dirtyFlushIntervalMs === null`),
 * lazy dirty-age flushing in `B2B_OA`, immediate paste-spike flushing when configured,
 * and localStorage write-ahead durability across refreshes and transient outages.
 */
export class TelemetryBatcher {
  private readonly sendBatch: TelemetryBatcherOptions['sendBatch'];
  private readonly storage: TelemetryStorage | null;
  private readonly now: () => number;
  private readonly editBurstQuietMs: number;
  private readonly fileFocusDebounceMs: number;
  private readonly maxBufferedEvents: number;
  private readonly onStateChange?: (snapshot: TelemetryBatcherSnapshot) => void;

  private sessionId: string | null = null;
  private mode: SessionMode | null = null;
  private policy: TelemetryPolicy | null = null;

  private pendingEvents: ClientTelemetryEventInput[] = [];
  private nextSeqId = 1;
  private lastAckedSeqId = 0;
  private lastError: string | null = null;

  private activeFilePath: string | null = null;
  private activeViewMode: 'code' | 'diff' = 'code';
  private activeFileEnteredAt: number | null = null;
  private pendingFocus: PendingFocusRecord | null = null;
  private editBurst: EditBurstAccumulator | null = null;

  private isActiveClockRunning = false;
  private activeSegmentStartedAt: number | null = null;
  private accumulatedActiveMs = 0;

  private focusTimer: ReturnType<typeof setTimeout> | null = null;
  private editTimer: ReturnType<typeof setTimeout> | null = null;
  private dirtyTimer: ReturnType<typeof setTimeout> | null = null;

  private inFlightFlush: Promise<void> | null = null;
  private inFlightSessionId: string | null = null;
  private lastAttemptedSeqId = 0;

  constructor(options: TelemetryBatcherOptions) {
    this.sendBatch = options.sendBatch;
    this.storage =
      options.storage === undefined ? resolveDefaultStorage() : options.storage;
    this.now = options.now ?? (() => Date.now());
    this.editBurstQuietMs = options.editBurstQuietMs ?? DEFAULT_EDIT_BURST_QUIET_MS;
    this.fileFocusDebounceMs =
      options.fileFocusDebounceMs ?? DEFAULT_FILE_FOCUS_DEBOUNCE_MS;
    this.maxBufferedEvents = Math.max(
      1,
      options.maxBufferedEvents ?? DEFAULT_MAX_BUFFERED_EVENTS
    );
    this.onStateChange = options.onStateChange;
  }

  getSnapshot(): TelemetryBatcherSnapshot {
    return {
      sessionId: this.sessionId,
      mode: this.mode,
      pendingCount: this.pendingEvents.length,
      nextSeqId: this.nextSeqId,
      lastAckedSeqId: this.lastAckedSeqId,
      flushing: this.inFlightFlush !== null,
      lastError: this.lastError,
    };
  }

  attachSession(
    sessionId: string,
    mode: SessionMode,
    serverLastFlushedSeqId = 0
  ): void {
    this.detachInternal();

    const safeServerSeqId = Math.max(0, Math.floor(serverLastFlushedSeqId));
    this.sessionId = sessionId;
    this.mode = mode;
    this.policy = getTelemetryPolicy(mode);
    this.lastAckedSeqId = safeServerSeqId;
    this.lastError = null;
    this.lastAttemptedSeqId = 0;

    this.isActiveClockRunning = true;
    this.activeSegmentStartedAt = this.now();
    this.accumulatedActiveMs = 0;

    const hydrated = this.readWal(sessionId);
    const pruned = hydrated
      ? hydrated.events.filter((evt) => evt.seqId > safeServerSeqId)
      : [];
    if (pruned.length > this.maxBufferedEvents) {
      pruned.splice(0, pruned.length - this.maxBufferedEvents);
    }
    this.pendingEvents = pruned;

    const maxPendingSeqId = pruned.reduce(
      (max, evt) => Math.max(max, evt.seqId),
      0
    );
    const persistedNext = hydrated?.nextSeqId ?? 1;
    this.nextSeqId = Math.max(
      persistedNext,
      maxPendingSeqId + 1,
      safeServerSeqId + 1,
      1
    );

    if (hydrated) {
      this.writeWal(sessionId, {
        nextSeqId: this.nextSeqId,
        events: this.pendingEvents,
      });
    }

    this.emitState();

    if (this.pendingEvents.length > 0) {
      void this.flushNow();
    }
  }

  recordFileFocus(
    filePath: string,
    viewMode: 'code' | 'diff' = 'code'
  ): void {
    if (!this.sessionId || !this.policy) return;

    if (
      this.pendingFocus &&
      this.pendingFocus.filePath === filePath &&
      this.pendingFocus.viewMode === viewMode
    ) {
      return;
    }

    if (
      !this.pendingFocus &&
      this.activeFilePath === filePath &&
      this.activeViewMode === viewMode
    ) {
      return;
    }

    // Rapid flip back to the already-active committed file cancels pending transient focus.
    if (
      this.pendingFocus &&
      this.activeFilePath === filePath &&
      this.activeViewMode === viewMode
    ) {
      this.clearFocusTimer();
      this.pendingFocus = null;
      return;
    }

    if (this.editBurst && this.editBurst.filePath !== filePath) {
      this.commitEditBurst();
    }

    const nowMs = this.now();
    const prevFilePath = this.pendingFocus
      ? this.pendingFocus.prevFilePath
      : this.activeFilePath;
    const dwellMs = this.pendingFocus
      ? this.pendingFocus.dwellMs
      : this.activeFilePath !== null && this.activeFileEnteredAt !== null
        ? Math.max(0, nowMs - this.activeFileEnteredAt)
        : 0;

    this.pendingFocus = {
      filePath,
      prevFilePath,
      dwellMs,
      viewMode,
      scheduledAt: nowMs,
    };

    this.clearFocusTimer();
    if (this.fileFocusDebounceMs <= 0) {
      this.commitPendingFocus();
      return;
    }

    const targetSessionId = this.sessionId;
    this.focusTimer = setTimeout(() => {
      this.focusTimer = null;
      if (this.sessionId !== targetSessionId) return;
      this.commitPendingFocus();
    }, this.fileFocusDebounceMs);
  }

  recordEditActivity(
    filePath: string,
    prevContent: string,
    nextContent: string,
    pastedChars = 0
  ): void {
    if (!this.sessionId || !this.policy) return;
    if (prevContent === nextContent && pastedChars <= 0) return;

    if (this.editBurst && this.editBurst.filePath !== filePath) {
      this.commitEditBurst();
    }

    const { linesAdded, linesRemoved } = computeLineDelta(prevContent, nextContent);
    const nowMs = this.now();
    const safePasteChars = Math.max(0, Math.floor(pastedChars));

    if (!this.editBurst) {
      this.editBurst = {
        filePath,
        linesAdded,
        linesRemoved,
        editCount: 1,
        maxPasteChunkChars: safePasteChars,
        startedAt: nowMs,
        lastEditedAt: nowMs,
      };
    } else {
      this.editBurst.linesAdded += linesAdded;
      this.editBurst.linesRemoved += linesRemoved;
      this.editBurst.editCount += 1;
      this.editBurst.maxPasteChunkChars = Math.max(
        this.editBurst.maxPasteChunkChars,
        safePasteChars
      );
      this.editBurst.lastEditedAt = nowMs;
    }

    if (
      this.policy.immediatePasteFlushChars !== null &&
      safePasteChars >= this.policy.immediatePasteFlushChars
    ) {
      this.commitEditBurst();
      void this.flushNow();
      return;
    }

    this.scheduleEditQuietCommit();
  }

  recordPaste(filePath: string, pastedChars: number): void {
    if (!this.sessionId || !this.policy) return;
    const safePasteChars = Math.max(0, Math.floor(pastedChars));
    if (safePasteChars <= 0) return;

    if (this.editBurst && this.editBurst.filePath !== filePath) {
      this.commitEditBurst();
    }

    const nowMs = this.now();
    if (!this.editBurst) {
      this.editBurst = {
        filePath,
        linesAdded: 0,
        linesRemoved: 0,
        editCount: 1,
        maxPasteChunkChars: safePasteChars,
        startedAt: nowMs,
        lastEditedAt: nowMs,
      };
    } else {
      this.editBurst.maxPasteChunkChars = Math.max(
        this.editBurst.maxPasteChunkChars,
        safePasteChars
      );
      this.editBurst.lastEditedAt = nowMs;
    }

    if (
      this.policy.immediatePasteFlushChars !== null &&
      safePasteChars >= this.policy.immediatePasteFlushChars
    ) {
      this.commitEditBurst();
      void this.flushNow();
      return;
    }

    this.scheduleEditQuietCommit();
  }

  recordLifecycle(
    state: 'ACTIVE' | 'HIDDEN' | 'IDLE' | 'RESUMED',
    reason?: string
  ): void {
    if (!this.sessionId || !this.policy) return;

    const nowMs = this.now();
    if (state === 'HIDDEN' || state === 'IDLE') {
      if (this.isActiveClockRunning && this.activeSegmentStartedAt !== null) {
        this.accumulatedActiveMs += Math.max(0, nowMs - this.activeSegmentStartedAt);
        this.activeSegmentStartedAt = null;
        this.isActiveClockRunning = false;
      }
    } else {
      if (!this.isActiveClockRunning) {
        this.activeSegmentStartedAt = nowMs;
        this.isActiveClockRunning = true;
      } else if (this.activeSegmentStartedAt !== null) {
        this.accumulatedActiveMs += Math.max(0, nowMs - this.activeSegmentStartedAt);
        this.activeSegmentStartedAt = nowMs;
      }
    }

    const activeDurationMs =
      this.accumulatedActiveMs +
      (this.isActiveClockRunning && this.activeSegmentStartedAt !== null
        ? Math.max(0, nowMs - this.activeSegmentStartedAt)
        : 0);

    const payload: SessionLifecyclePayload = {
      state,
      activeDurationMs,
      ...(reason !== undefined ? { reason } : {}),
    };

    const shouldKeepaliveFlush =
      state === 'HIDDEN' && this.policy.flushOnVisibilityHidden;

    this.enqueueEvent(
      'SESSION_LIFECYCLE',
      payload as unknown as Record<string, unknown>,
      { skipAutoFlush: shouldKeepaliveFlush }
    );

    if (shouldKeepaliveFlush) {
      void this.flushNow({ keepalive: true });
    }
  }

  async flushNow(options?: { keepalive?: boolean }): Promise<void> {
    if (!this.sessionId || !this.policy) {
      return;
    }

    const targetSessionId = this.sessionId;
    const policy = this.policy;

    // Finalize in-progress accumulators in causal order before inspecting queue.
    this.commitPendingFocus(true);
    this.commitEditBurst(true);

    if (this.inFlightFlush) {
      const sameSession = this.inFlightSessionId === targetSessionId;
      const prevMaxAttempted = this.lastAttemptedSeqId;
      await this.inFlightFlush;
      if (this.sessionId !== targetSessionId || this.pendingEvents.length === 0) {
        return;
      }
      const maxPending = this.pendingEvents[this.pendingEvents.length - 1].seqId;
      if (sameSession && maxPending <= prevMaxAttempted && !options?.keepalive) {
        return;
      }
    }

    if (this.pendingEvents.length === 0) {
      return;
    }

    this.clearDirtyTimer();

    const runFlush = async () => {
      while (this.sessionId === targetSessionId && this.pendingEvents.length > 0) {
        const chunk = this.takeNextChunk(targetSessionId, policy);
        const chunkMaxSeqId = chunk[chunk.length - 1].seqId;
        this.lastAttemptedSeqId = Math.max(this.lastAttemptedSeqId, chunkMaxSeqId);

        try {
          const response = await this.sendBatch(
            {
              sessionId: targetSessionId,
              events: chunk,
            },
            options?.keepalive !== undefined
              ? { keepalive: options.keepalive }
              : undefined
          );

          if (this.sessionId !== targetSessionId) {
            return;
          }

          const beforeLen = this.pendingEvents.length;
          this.pendingEvents = this.pendingEvents.filter(
            (evt) => evt.seqId > response.highestSeqId
          );
          this.lastAckedSeqId = Math.max(
            this.lastAckedSeqId,
            response.highestSeqId
          );
          this.lastError = null;

          this.writeWal(targetSessionId, {
            nextSeqId: this.nextSeqId,
            events: this.pendingEvents,
          });
          this.emitState();

          if (this.pendingEvents.length === beforeLen) {
            // Defensive guard if server did not advance highestSeqId.
            break;
          }
        } catch (err) {
          if (this.sessionId !== targetSessionId) {
            return;
          }
          const statusCode = extractStatusCode(err);
          const message =
            err instanceof Error ? err.message : 'Telemetry ingest failed';
          this.lastError = message;

          if (statusCode === 404 || statusCode === 409) {
            // Session is already submitted or gone; stop retrying and wipe WAL.
            this.clearPendingStateOnly();
            this.removeWal(targetSessionId);
            this.emitState();
            return;
          }

          // Transient failure: preserve pendingEvents & WAL for later retry.
          this.scheduleDirtyTimerIfNeeded();
          this.emitState();
          return;
        }
      }

      if (this.sessionId === targetSessionId && this.pendingEvents.length === 0) {
        this.clearDirtyTimer();
      }
    };

    const promise = runFlush().finally(() => {
      if (this.inFlightFlush === promise) {
        this.inFlightFlush = null;
        this.inFlightSessionId = null;
        this.emitState();
      }
    });

    this.inFlightFlush = promise;
    this.inFlightSessionId = targetSessionId;
    this.emitState();
    await promise;
  }

  getLastEnqueuedSeqId(): number {
    if (!this.sessionId) {
      return 0;
    }
    return Math.max(this.lastAckedSeqId, this.nextSeqId - 1);
  }

  clearSession(sessionId?: string): void {
    const target = sessionId ?? this.sessionId;
    if (target) {
      this.removeWal(target);
    }
    if (!sessionId || sessionId === this.sessionId) {
      this.detachInternal();
      this.emitState();
    }
  }

  dispose(): void {
    this.detachInternal();
    this.emitState();
  }

  private takeNextChunk(
    sessionId: string,
    policy: TelemetryPolicy
  ): ClientTelemetryEventInput[] {
    const maxCount = Math.min(this.pendingEvents.length, policy.maxBatchSize);
    const chunk: ClientTelemetryEventInput[] = [];
    // Account for envelope overhead: {"sessionId":"<id>","events":[...]}
    let bytes = textEncoder.encode(`{"sessionId":${JSON.stringify(sessionId)},"events":[]}`).byteLength;

    for (let i = 0; i < maxCount; i += 1) {
      const evt = this.pendingEvents[i];
      const evtBytes = textEncoder.encode(JSON.stringify(evt)).byteLength + (chunk.length > 0 ? 1 : 0);
      if (chunk.length > 0 && bytes + evtBytes > policy.maxBatchBytes) {
        break;
      }
      chunk.push(evt);
      bytes += evtBytes;
    }

    return chunk;
  }

  private detachInternal(): void {
    this.clearFocusTimer();
    this.clearEditTimer();
    this.clearDirtyTimer();
    this.sessionId = null;
    this.mode = null;
    this.policy = null;
    this.pendingEvents = [];
    this.nextSeqId = 1;
    this.lastAckedSeqId = 0;
    this.lastError = null;
    this.activeFilePath = null;
    this.activeViewMode = 'code';
    this.activeFileEnteredAt = null;
    this.pendingFocus = null;
    this.editBurst = null;
    this.isActiveClockRunning = false;
    this.activeSegmentStartedAt = null;
    this.accumulatedActiveMs = 0;
    this.lastAttemptedSeqId = 0;
  }

  private clearPendingStateOnly(): void {
    this.clearFocusTimer();
    this.clearEditTimer();
    this.clearDirtyTimer();
    this.pendingEvents = [];
    this.pendingFocus = null;
    this.editBurst = null;
  }

  private commitPendingFocus(skipAutoFlush = false): void {
    this.clearFocusTimer();
    if (!this.pendingFocus || !this.sessionId) return;

    const focus = this.pendingFocus;
    this.pendingFocus = null;

    const payload: FileFocusPayload = {
      filePath: focus.filePath,
      prevFilePath: focus.prevFilePath,
      dwellMs: focus.dwellMs,
      viewMode: focus.viewMode,
    };

    this.activeFilePath = focus.filePath;
    this.activeViewMode = focus.viewMode;
    this.activeFileEnteredAt = focus.scheduledAt;

    this.enqueueEvent(
      'FILE_FOCUS',
      payload as unknown as Record<string, unknown>,
      { skipAutoFlush }
    );
  }

  private commitEditBurst(skipAutoFlush = false): void {
    this.clearEditTimer();
    if (!this.editBurst || !this.sessionId) return;

    const burst = this.editBurst;
    this.editBurst = null;

    const payload: EditBurstPayload = {
      filePath: burst.filePath,
      linesAdded: burst.linesAdded,
      linesRemoved: burst.linesRemoved,
      maxPasteChunkChars: burst.maxPasteChunkChars,
      editCount: burst.editCount,
      durationMs: Math.max(0, burst.lastEditedAt - burst.startedAt),
    };

    this.enqueueEvent(
      'EDIT_BURST',
      payload as unknown as Record<string, unknown>,
      { skipAutoFlush }
    );
  }

  private scheduleEditQuietCommit(): void {
    this.clearEditTimer();
    if (!this.sessionId) return;
    if (this.editBurstQuietMs <= 0) {
      this.commitEditBurst();
      return;
    }
    const targetSessionId = this.sessionId;
    this.editTimer = setTimeout(() => {
      this.editTimer = null;
      if (this.sessionId !== targetSessionId) return;
      this.commitEditBurst();
    }, this.editBurstQuietMs);
  }

  private enqueueEvent(
    eventType: TelemetryClientEventType,
    payload: Record<string, unknown>,
    options?: { skipAutoFlush?: boolean }
  ): void {
    if (!this.sessionId || !this.policy) return;

    const seqId = this.nextSeqId++;
    const event: ClientTelemetryEventInput = {
      seqId,
      eventType,
      clientTs: new Date(this.now()).toISOString(),
      payload,
    };

    this.pendingEvents.push(event);
    if (this.pendingEvents.length > this.maxBufferedEvents) {
      this.pendingEvents.splice(
        0,
        this.pendingEvents.length - this.maxBufferedEvents
      );
    }

    this.writeWal(this.sessionId, {
      nextSeqId: this.nextSeqId,
      events: this.pendingEvents,
    });
    this.emitState();

    if (options?.skipAutoFlush) {
      return;
    }

    const batchBytes = textEncoder.encode(
      JSON.stringify({
        sessionId: this.sessionId,
        events: this.pendingEvents,
      })
    ).byteLength;

    if (
      this.pendingEvents.length >= this.policy.maxBatchSize ||
      batchBytes >= this.policy.maxBatchBytes
    ) {
      this.clearDirtyTimer();
      void this.flushNow();
      return;
    }

    this.scheduleDirtyTimerIfNeeded();
  }

  private scheduleDirtyTimerIfNeeded(): void {
    if (
      !this.sessionId ||
      !this.policy ||
      this.policy.dirtyFlushIntervalMs === null ||
      this.pendingEvents.length === 0 ||
      this.dirtyTimer !== null
    ) {
      return;
    }

    const targetSessionId = this.sessionId;
    this.dirtyTimer = setTimeout(() => {
      this.dirtyTimer = null;
      if (this.sessionId === targetSessionId && this.pendingEvents.length > 0) {
        void this.flushNow();
      }
    }, this.policy.dirtyFlushIntervalMs);
  }

  private clearFocusTimer(): void {
    if (this.focusTimer !== null) {
      clearTimeout(this.focusTimer);
      this.focusTimer = null;
    }
  }

  private clearEditTimer(): void {
    if (this.editTimer !== null) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
  }

  private clearDirtyTimer(): void {
    if (this.dirtyTimer !== null) {
      clearTimeout(this.dirtyTimer);
      this.dirtyTimer = null;
    }
  }

  private storageKey(sessionId: string): string {
    return `${STORAGE_KEY_PREFIX}${sessionId}`;
  }

  private readWal(sessionId: string): PersistedTelemetryWal | null {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(this.storageKey(sessionId));
      return parsePersistedWal(raw);
    } catch {
      return null;
    }
  }

  private writeWal(sessionId: string, wal: PersistedTelemetryWal): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.storageKey(sessionId), JSON.stringify(wal));
    } catch {
      // Degrade gracefully when storage is full or restricted.
    }
  }

  private removeWal(sessionId: string): void {
    if (!this.storage) return;
    try {
      this.storage.removeItem(this.storageKey(sessionId));
    } catch {
      // Ignore storage removal errors.
    }
  }

  private emitState(): void {
    this.onStateChange?.(this.getSnapshot());
  }
}
