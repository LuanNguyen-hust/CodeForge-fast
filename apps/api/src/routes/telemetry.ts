import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { IAuthVerifier } from '../auth/auth-verifier';
import type { ApiConfig } from '../config/env';
import type { TelemetryService } from '../services/telemetry-service';

const SessionIdParamsSchema = z.object({
  id: z.string().uuid('Invalid session ID'),
});

const ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const ClientTelemetryEventSchema = z.object({
  seqId: z.number().int().positive('seqId must be a positive integer'),
  eventType: z.enum(['FILE_FOCUS', 'EDIT_BURST', 'SESSION_LIFECYCLE']),
  clientTs: z
    .string()
    .refine((val) => ISO_TIMESTAMP_REGEX.test(val) && !Number.isNaN(Date.parse(val)), {
      message: 'clientTs must be a valid ISO-8601 timestamp',
    }),
  payload: z.record(z.unknown()),
});

const IngestTelemetryBodySchema = z.object({
  sessionId: z.string().uuid('Invalid sessionId'),
  events: z.array(ClientTelemetryEventSchema).min(1, 'events must contain at least 1 event'),
});

const ListTelemetryQuerySchema = z.object({
  afterSeqId: z.coerce.number().int().nonnegative().optional(),
  source: z.enum(['CLIENT', 'SERVER']).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

export interface TelemetryRouteDeps {
  config: ApiConfig;
  authVerifier: IAuthVerifier;
  telemetryService: TelemetryService;
}

export async function registerTelemetryRoutes(
  app: FastifyInstance,
  deps: TelemetryRouteDeps
): Promise<void> {
  app.post(
    '/api/v1/telemetry',
    {
      bodyLimit: deps.config.telemetryMaxBatchBytes + 16_384,
      config: {
        rateLimit: {
          max: Math.max(deps.config.runRateLimitMax * 6, 300),
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const user = deps.authVerifier.verify(request.headers);
      const body = IngestTelemetryBodySchema.parse(request.body);
      const contentLengthHeader = request.headers['content-length'];
      const parsedLength =
        typeof contentLengthHeader === 'string' ? Number(contentLengthHeader) : NaN;
      const rawBodyBytes = Number.isFinite(parsedLength) && parsedLength >= 0 ? parsedLength : undefined;

      const result = await deps.telemetryService.ingestClientBatch(
        user.userId,
        body,
        rawBodyBytes
      );
      return reply.code(202).send(result);
    }
  );

  app.get('/api/sessions/:id/telemetry', async (request, reply) => {
    const user = deps.authVerifier.verify(request.headers);
    const { id } = SessionIdParamsSchema.parse(request.params);
    const query = ListTelemetryQuerySchema.parse(request.query);
    const result = await deps.telemetryService.getSessionTelemetry(id, user.userId, query);
    return reply.code(200).send(result);
  });
}
