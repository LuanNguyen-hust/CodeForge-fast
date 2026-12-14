export type PatchSyncStatus = 'idle' | 'pending' | 'syncing' | 'synced' | 'error';

export interface PatchSyncSnapshot {
  status: PatchSyncStatus;
  syncedRevision: number;
  error: string | null;
}

export interface PatchSyncSchedulerOptions {
  debounceMs: number;
  maxPatchBytes: number;
  syncFn: (patch: string, signal: AbortSignal) => Promise<void>;
  onStateChange: (snapshot: PatchSyncSnapshot) => void;
}

const textEncoder = new TextEncoder();

export class PatchSyncScheduler {
  private readonly debounceMs: number;
  private readonly maxPatchBytes: number;
  private readonly syncFn: (patch: string, signal: AbortSignal) => Promise<void>;
  private readonly onStateChange: (snapshot: PatchSyncSnapshot) => void;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private activeAbort: AbortController | null = null;
  private inFlightRevision = -1;
  private inFlightPromise: Promise<void> | null = null;

  private latestRevision = 0;
  private latestPatch = '';
  private syncedRevision = 0;
  private generation = 0;
  private retryAttempts = 0;

  constructor(options: PatchSyncSchedulerOptions) {
    this.debounceMs = options.debounceMs;
    this.maxPatchBytes = options.maxPatchBytes;
    this.syncFn = options.syncFn;
    this.onStateChange = options.onStateChange;
  }

  seedPending(patch: string, revision: number): void {
    this.clearTimers();
    this.latestRevision = revision;
    this.latestPatch = patch;
    this.syncedRevision = revision - 1;
    this.retryAttempts = 0;
  }

  schedule(patch: string, revision: number): void {
    this.clearTimers();
    this.latestRevision = revision;
    this.latestPatch = patch;
    this.retryAttempts = 0;

    const bytes = textEncoder.encode(patch).byteLength;
    if (bytes > this.maxPatchBytes) {
      this.abortInFlight();
      this.onStateChange({
        status: 'error',
        syncedRevision: this.syncedRevision,
        error: `Patch size (${bytes} bytes) exceeds limit of ${this.maxPatchBytes} bytes`,
      });
      return;
    }

    this.onStateChange({
      status: 'pending',
      syncedRevision: this.syncedRevision,
      error: null,
    });

    const scheduledGeneration = this.generation;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (scheduledGeneration !== this.generation) {
        return;
      }
      void this.dispatchSync(this.latestPatch, this.latestRevision, scheduledGeneration, true).catch(
        () => undefined
      );
    }, this.debounceMs);
  }

  async flushNow(): Promise<void> {
    this.clearTimers();

    while (this.syncedRevision !== this.latestRevision) {
      const targetRevision = this.latestRevision;
      const targetPatch = this.latestPatch;
      const bytes = textEncoder.encode(targetPatch).byteLength;
      if (bytes > this.maxPatchBytes) {
        const msg = `Patch size (${bytes} bytes) exceeds limit of ${this.maxPatchBytes} bytes`;
        this.onStateChange({
          status: 'error',
          syncedRevision: this.syncedRevision,
          error: msg,
        });
        throw new Error(msg);
      }

      if (this.inFlightPromise && this.inFlightRevision === targetRevision) {
        await this.inFlightPromise;
        continue;
      }

      await this.dispatchSync(targetPatch, targetRevision, this.generation, false);
    }
  }

  cancel(): void {
    this.generation += 1;
    this.clearTimers();
    this.abortInFlight();
    this.inFlightPromise = null;
    this.inFlightRevision = -1;
    this.retryAttempts = 0;
  }

  reset(initialRevision = 0): void {
    this.cancel();
    this.latestRevision = initialRevision;
    this.syncedRevision = initialRevision;
    this.latestPatch = '';
  }

  private clearTimers(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private abortInFlight(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
  }

  private scheduleRetry(expectedGeneration: number): void {
    if (this.retryAttempts >= 3 || expectedGeneration !== this.generation) {
      return;
    }
    const delayMs = 1000 * 2 ** this.retryAttempts;
    this.retryAttempts += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (
        expectedGeneration !== this.generation ||
        this.syncedRevision === this.latestRevision
      ) {
        return;
      }
      void this.dispatchSync(this.latestPatch, this.latestRevision, expectedGeneration, true).catch(
        () => undefined
      );
    }, delayMs);
  }

  private dispatchSync(
    patch: string,
    revision: number,
    expectedGeneration: number,
    allowRetryOnFailure: boolean
  ): Promise<void> {
    this.abortInFlight();

    const controller = new AbortController();
    this.activeAbort = controller;
    this.inFlightRevision = revision;

    this.onStateChange({
      status: 'syncing',
      syncedRevision: this.syncedRevision,
      error: null,
    });

    let promise!: Promise<void>;
    promise = (async () => {
      try {
        await this.syncFn(patch, controller.signal);
        if (expectedGeneration !== this.generation || controller.signal.aborted) {
          return;
        }
        this.syncedRevision = revision;
        this.retryAttempts = 0;
        if (revision === this.latestRevision) {
          this.onStateChange({
            status: 'synced',
            syncedRevision: revision,
            error: null,
          });
        }
      } catch (err) {
        if (expectedGeneration !== this.generation || controller.signal.aborted) {
          return;
        }
        const message = err instanceof Error ? err.message : 'Failed to sync patch';
        const statusCode =
          typeof (err as { statusCode?: unknown })?.statusCode === 'number'
            ? (err as { statusCode: number }).statusCode
            : 0;
        const retryable = statusCode === 0 || statusCode === 408 || statusCode === 429 || statusCode >= 500;
        this.onStateChange({
          status: 'error',
          syncedRevision: this.syncedRevision,
          error: message,
        });
        if (allowRetryOnFailure && retryable) {
          this.scheduleRetry(expectedGeneration);
        }
        throw err;
      } finally {
        if (this.activeAbort === controller) {
          this.activeAbort = null;
        }
        if (this.inFlightPromise === promise) {
          this.inFlightPromise = null;
          this.inFlightRevision = -1;
        }
      }
    })();

    this.inFlightPromise = promise;
    return promise;
  }
}
