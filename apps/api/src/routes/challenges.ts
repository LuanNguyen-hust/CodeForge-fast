import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ChallengeService } from '../services/challenge-service';

const SlugParamsSchema = z.object({
  slug: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/, 'Invalid challenge slug'),
});

export async function registerChallengeRoutes(
  app: FastifyInstance,
  challengeService: ChallengeService
): Promise<void> {
  app.get('/api/challenges', async (_request, reply) => {
    const challenges = await challengeService.listChallenges();
    return reply.code(200).send({ challenges });
  });

  app.get('/api/challenges/:slug', async (request, reply) => {
    const { slug } = SlugParamsSchema.parse(request.params);
    const challenge = await challengeService.getChallengeBySlug(slug);
    return reply.code(200).send(challenge);
  });
}
