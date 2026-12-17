import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { SessionCheckpointRecord, SessionStatus } from '@codeforge/shared-types';
import { ConflictError, NotFoundError } from '../errors/app-error';

export interface CreateCheckpointRecordInput {
  sessionId: string;
  maxCheckpoints: number;
  label?: string;
  gitPatch: string;
  diffHash: string;
  patchBytes: number;
  filesTouched: string[];
  locDelta: number;
  publicTestsPassed: number | null;
  publicTestsFailed: number | null;
}

export interface ICheckpointRepository {
  createCheckpointAtomically(input: CreateCheckpointRecordInput): Promise<SessionCheckpointRecord>;
  listBySession(sessionId: string): Promise<SessionCheckpointRecord[]>;
  findByIdForSession(sessionId: string, checkpointId: string): Promise<SessionCheckpointRecord | null>;
}

function resolveCheckpointLabel(label: string | undefined, nextIndex: number): string {
  const trimmed = label?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : `Checkpoint #${nextIndex}`;
}

function mapPrismaRow(row: {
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
  createdAt: Date;
}): SessionCheckpointRecord {
  return {
    id: row.id,
    sessionId: row.sessionId,
    checkpointIndex: row.checkpointIndex,
    label: row.label,
    gitPatch: row.gitPatch,
    diffHash: row.diffHash,
    patchBytes: row.patchBytes,
    filesTouched: [...row.filesTouched],
    locDelta: row.locDelta,
    publicTestsPassed: row.publicTestsPassed,
    publicTestsFailed: row.publicTestsFailed,
    createdAt: row.createdAt.toISOString(),
  };
}

export class PrismaCheckpointRepository implements ICheckpointRepository {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async createCheckpointAtomically(
    input: CreateCheckpointRecordInput
  ): Promise<SessionCheckpointRecord> {
    return this.prisma.$transaction(async (tx) => {
      const sessionRows = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status::text AS status
        FROM sessions
        WHERE id = ${input.sessionId}::uuid
        FOR UPDATE
      `;

      if (sessionRows.length === 0) {
        throw new NotFoundError('Session not found');
      }
      if (sessionRows[0].status !== 'ACTIVE') {
        throw new ConflictError(
          'Cannot save checkpoint for a non-active session',
          'SESSION_NOT_ACTIVE'
        );
      }

      const agg = await tx.sessionCheckpoint.aggregate({
        where: { sessionId: input.sessionId },
        _count: { _all: true },
        _max: { checkpointIndex: true },
      });

      const currentCount = agg._count._all;
      if (currentCount >= input.maxCheckpoints) {
        throw new ConflictError(
          `Maximum of ${input.maxCheckpoints} checkpoints reached for this session`,
          'CHECKPOINT_LIMIT_REACHED'
        );
      }

      const nextIndex = (agg._max.checkpointIndex ?? 0) + 1;
      const resolvedLabel = resolveCheckpointLabel(input.label, nextIndex);

      const created = await tx.sessionCheckpoint.create({
        data: {
          sessionId: input.sessionId,
          checkpointIndex: nextIndex,
          label: resolvedLabel,
          gitPatch: input.gitPatch,
          diffHash: input.diffHash,
          patchBytes: input.patchBytes,
          filesTouched: input.filesTouched,
          locDelta: input.locDelta,
          publicTestsPassed: input.publicTestsPassed,
          publicTestsFailed: input.publicTestsFailed,
        },
      });

      return mapPrismaRow(created);
    });
  }

  async listBySession(sessionId: string): Promise<SessionCheckpointRecord[]> {
    const rows = await this.prisma.sessionCheckpoint.findMany({
      where: { sessionId },
      orderBy: [{ checkpointIndex: 'asc' }],
    });
    return rows.map(mapPrismaRow);
  }

  async findByIdForSession(
    sessionId: string,
    checkpointId: string
  ): Promise<SessionCheckpointRecord | null> {
    const row = await this.prisma.sessionCheckpoint.findFirst({
      where: {
        id: checkpointId,
        sessionId,
      },
    });
    return row ? mapPrismaRow(row) : null;
  }
}

export interface InMemoryCheckpointRepositoryOptions {
  getSessionStatus?: (sessionId: string) => SessionStatus | null;
}

function cloneCheckpointRecord(record: SessionCheckpointRecord): SessionCheckpointRecord {
  return {
    ...record,
    filesTouched: [...record.filesTouched],
  };
}

export class InMemoryCheckpointRepository implements ICheckpointRepository {
  private readonly checkpointsBySession = new Map<string, SessionCheckpointRecord[]>();
  private readonly getSessionStatus?: (sessionId: string) => SessionStatus | null;

  constructor(options: InMemoryCheckpointRepositoryOptions = {}) {
    this.getSessionStatus = options.getSessionStatus;
  }

  async createCheckpointAtomically(
    input: CreateCheckpointRecordInput
  ): Promise<SessionCheckpointRecord> {
    if (this.getSessionStatus) {
      const status = this.getSessionStatus(input.sessionId);
      if (status === null) {
        throw new NotFoundError('Session not found');
      }
      if (status !== 'ACTIVE') {
        throw new ConflictError(
          'Cannot save checkpoint for a non-active session',
          'SESSION_NOT_ACTIVE'
        );
      }
    }

    const existing = this.checkpointsBySession.get(input.sessionId) ?? [];
    if (existing.length >= input.maxCheckpoints) {
      throw new ConflictError(
        `Maximum of ${input.maxCheckpoints} checkpoints reached for this session`,
        'CHECKPOINT_LIMIT_REACHED'
      );
    }

    const maxIndex = existing.reduce((max, item) => Math.max(max, item.checkpointIndex), 0);
    const nextIndex = maxIndex + 1;
    const resolvedLabel = resolveCheckpointLabel(input.label, nextIndex);

    const record: SessionCheckpointRecord = {
      id: crypto.randomUUID(),
      sessionId: input.sessionId,
      checkpointIndex: nextIndex,
      label: resolvedLabel,
      gitPatch: input.gitPatch,
      diffHash: input.diffHash,
      patchBytes: input.patchBytes,
      filesTouched: [...input.filesTouched],
      locDelta: input.locDelta,
      publicTestsPassed: input.publicTestsPassed,
      publicTestsFailed: input.publicTestsFailed,
      createdAt: new Date().toISOString(),
    };

    existing.push(record);
    this.checkpointsBySession.set(input.sessionId, existing);
    return cloneCheckpointRecord(record);
  }

  async listBySession(sessionId: string): Promise<SessionCheckpointRecord[]> {
    const list = this.checkpointsBySession.get(sessionId) ?? [];
    return [...list]
      .sort((a, b) => a.checkpointIndex - b.checkpointIndex)
      .map(cloneCheckpointRecord);
  }

  async findByIdForSession(
    sessionId: string,
    checkpointId: string
  ): Promise<SessionCheckpointRecord | null> {
    const list = this.checkpointsBySession.get(sessionId) ?? [];
    const found = list.find((item) => item.id === checkpointId);
    return found ? cloneCheckpointRecord(found) : null;
  }
}
