import { PrismaClient } from '@prisma/client';
import { ExecutionStatus } from '@codeforge/shared-types';

export const prisma = new PrismaClient();

export { ExecutionStatus };
