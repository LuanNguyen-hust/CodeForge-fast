import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { IAuthVerifier } from '../auth/auth-verifier';
import type { ApiConfig } from '../config/env';
import type { ExecutionService } from '../services/execution-service';
import type { SessionService } from '../services/session-service';

const SessionIdParamsSchema = z.object({
  id: z.string().uuid('Invalid session ID'),
});

const CreateSessionBodySchema = z.object({
  challengeSlug: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/, 'Invalid challenge slug'),
  mode: z.enum(['B2C_TRAIN', 'B2B_OA']).default('B2C_TRAIN'),
  oaAssessmentId: z.string().uuid().nullable().optional(),
});

const SavePatchBodySchema = z.object({
  gitPatch: z.string(),
});

const ExecuteBodySchema = z
  .object({
    gitPatch: z.string().optional(),
  })
  .optional();

const SubmitBodySchema = z
  .object({
    gitPatch: z.string().optional(),
    expectedLastSeqId: z.number().int().nonnegative().optional(),
    checkpointId: z.string().uuid('Invalid checkpointId').optional(),
  })
  .refine(
    (data) => !(data.gitPatch !== undefined && data.checkpointId !== undefined),
    { message: 'Cannot specify both gitPatch and checkpointId when submitting' }
  )
  .optional();

export interface SessionRouteDeps {
  config: ApiConfig;
  authVerifier: IAuthVerifier;
  sessionService: SessionService;
  executionService: ExecutionService;
}

export async function registerSessionRoutes(
  app: FastifyInstance,
  deps: SessionRouteDeps
): Promise<void> {
  const patchBodyLimit = Math.min(deps.config.maxPatchBytes * 2 + 65_536, 20_971_520);

  app.post(
    '/api/sessions',
    {
      config: {
        rateLimit: {
          max: Math.max(deps.config.runRateLimitMax, 120),
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const user = deps.authVerifier.verify(request.headers);
      const body = CreateSessionBodySchema.parse(request.body);
      const session = await deps.sessionService.createSession({
        userId: user.userId,
        challengeSlug: body.challengeSlug,
        mode: body.mode,
        oaAssessmentId: body.oaAssessmentId ?? null,
      });
      return reply.code(201).send(session);
    }
  );

  app.get('/api/sessions/:id', async (request, reply) => {
    const user = deps.authVerifier.verify(request.headers);
    const { id } = SessionIdParamsSchema.parse(request.params);
    const session = await deps.sessionService.getSession(id, user.userId);
    return reply.code(200).send(session);
  });

  app.put(
    '/api/sessions/:id/patch',
    {
      bodyLimit: patchBodyLimit,
      config: {
        rateLimit: {
          max: Math.max(deps.config.runRateLimitMax * 4, 240),
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const user = deps.authVerifier.verify(request.headers);
      const { id } = SessionIdParamsSchema.parse(request.params);
      const body = SavePatchBodySchema.parse(request.body);
      const result = await deps.sessionService.syncPatch(id, user.userId, body.gitPatch);
      return reply.code(200).send(result);
    }
  );

  app.post(
    '/api/sessions/:id/run',
    {
      bodyLimit: patchBodyLimit,
      config: {
        rateLimit: {
          max: deps.config.runRateLimitMax,
          timeWindow: deps.config.runRateLimitWindowMs,
        },
      },
    },
    async (request, reply) => {
      const user = deps.authVerifier.verify(request.headers);
      const { id } = SessionIdParamsSchema.parse(request.params);
      const body = ExecuteBodySchema.parse(request.body);
      const result = await deps.executionService.runPublic(id, user.userId, body?.gitPatch);
      return reply.code(200).send(result);
    }
  );

  app.post(
    '/api/sessions/:id/submit',
    {
      bodyLimit: patchBodyLimit,
      config: {
        rateLimit: {
          max: deps.config.submitRateLimitMax,
          timeWindow: deps.config.submitRateLimitWindowMs,
        },
      },
    },
    async (request, reply) => {
      const user = deps.authVerifier.verify(request.headers);
      const { id } = SessionIdParamsSchema.parse(request.params);
      const body = SubmitBodySchema.parse(request.body);
      const result = await deps.executionService.submitSolution(
        id,
        user.userId,
        body?.gitPatch,
        body?.expectedLastSeqId,
        body?.checkpointId
      );
      return reply.code(200).send(result);
    }
  );
}
