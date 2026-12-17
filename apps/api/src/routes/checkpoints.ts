import type { FastifyInstance } from 'fastify';
import { MAX_CHECKPOINT_LABEL_LENGTH } from '@codeforge/shared-types';
import { z } from 'zod';
import type { IAuthVerifier } from '../auth/auth-verifier';
import type { ApiConfig } from '../config/env';
import type { CheckpointService } from '../services/checkpoint-service';

const SessionIdParamsSchema = z.object({
  id: z.string().uuid('Invalid session ID'),
});

const CreateCheckpointBodySchema = z
  .object({
    label: z
      .string()
      .refine((val) => val.trim().length <= MAX_CHECKPOINT_LABEL_LENGTH, {
        message: `Checkpoint label exceeds maximum length of ${MAX_CHECKPOINT_LABEL_LENGTH} characters`,
      })
      .optional(),
    gitPatch: z.string().optional(),
  })
  .optional();

export interface CheckpointRouteDeps {
  config: ApiConfig;
  authVerifier: IAuthVerifier;
  checkpointService: CheckpointService;
}

export async function registerCheckpointRoutes(
  app: FastifyInstance,
  deps: CheckpointRouteDeps
): Promise<void> {
  const patchBodyLimit = Math.min(deps.config.maxPatchBytes * 2 + 65_536, 20_971_520);

  app.get('/api/sessions/:id/checkpoints', async (request, reply) => {
    const user = deps.authVerifier.verify(request.headers);
    const { id } = SessionIdParamsSchema.parse(request.params);
    const result = await deps.checkpointService.listCheckpoints(id, user.userId);
    return reply.code(200).send(result);
  });

  app.post(
    '/api/sessions/:id/checkpoints',
    {
      bodyLimit: patchBodyLimit,
      config: {
        rateLimit: {
          max: Math.max(deps.config.runRateLimitMax * 4, 60),
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const user = deps.authVerifier.verify(request.headers);
      const { id } = SessionIdParamsSchema.parse(request.params);
      const body = CreateCheckpointBodySchema.parse(request.body);
      const created = await deps.checkpointService.createCheckpoint(id, user.userId, {
        label: body?.label,
        gitPatch: body?.gitPatch,
      });
      return reply.code(201).send(created);
    }
  );
}
