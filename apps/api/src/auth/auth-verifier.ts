import crypto from 'node:crypto';
import { z } from 'zod';
import { UnauthorizedError } from '../errors/app-error';

export interface AuthUser {
  userId: string;
}

export interface IAuthVerifier {
  verify(headers: Record<string, string | string[] | undefined>): AuthUser;
}

const UuidSchema = z.string().uuid();
const TokenPayloadSchema = z.object({
  sub: UuidSchema,
  exp: z.number().int(),
});

function signPayload(payloadB64: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function issueAccessToken(userId: string, secret: string, ttlSeconds: number): string {
  const payload = {
    sub: userId,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signPayload(payloadB64, secret);
  return `${payloadB64}.${signature}`;
}

function readSingleHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const val = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(val)) {
    return val[0];
  }
  return val;
}

export interface HmacAuthVerifierOptions {
  secret: string;
  allowDevUserHeader: boolean;
}

export class HmacAuthVerifier implements IAuthVerifier {
  private readonly secret: string;
  private readonly allowDevUserHeader: boolean;

  constructor(options: HmacAuthVerifierOptions) {
    this.secret = options.secret;
    this.allowDevUserHeader = options.allowDevUserHeader;
  }

  verify(headers: Record<string, string | string[] | undefined>): AuthUser {
    const authHeader = readSingleHeader(headers, 'authorization');
    if (authHeader !== undefined) {
      return this.verifyBearerToken(authHeader);
    }

    if (this.allowDevUserHeader) {
      const devUser = readSingleHeader(headers, 'x-user-id');
      if (devUser !== undefined) {
        const parsed = UuidSchema.safeParse(devUser.trim());
        if (!parsed.success) {
          throw new UnauthorizedError('Invalid x-user-id header');
        }
        return { userId: parsed.data };
      }
    }

    throw new UnauthorizedError('Missing authentication credentials');
  }

  private verifyBearerToken(authHeader: string): AuthUser {
    if (!authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Authorization header must use Bearer scheme');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new UnauthorizedError('Malformed bearer token');
    }

    const [payloadB64, providedSig] = parts;
    const expectedSig = signPayload(payloadB64, this.secret);
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new UnauthorizedError('Invalid bearer token signature');
    }

    let decodedJson: unknown;
    try {
      decodedJson = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedError('Invalid bearer token payload');
    }

    const parsed = TokenPayloadSchema.safeParse(decodedJson);
    if (!parsed.success) {
      throw new UnauthorizedError('Invalid bearer token claims');
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (parsed.data.exp <= nowSeconds) {
      throw new UnauthorizedError('Bearer token expired');
    }

    return { userId: parsed.data.sub };
  }
}
