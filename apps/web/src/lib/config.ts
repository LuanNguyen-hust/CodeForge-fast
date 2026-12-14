import { z } from 'zod';

const HttpUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'API base URL must use http: or https: scheme')
  .transform((value) => value.replace(/\/+$/, ''));

const emptyToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const OptionalUuidSchema = z.preprocess(
  emptyToUndefined,
  z.string().uuid().optional()
);

const RawWebEnvSchema = z.object({
  NEXT_PUBLIC_API_BASE_URL: z.preprocess(
    emptyToUndefined,
    HttpUrlSchema.default('http://localhost:3001')
  ),
  NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(50).max(10_000).default(400)
  ),
  NEXT_PUBLIC_MAX_PATCH_BYTES: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1024).max(10_485_760).default(262_144)
  ),
  NEXT_PUBLIC_REQUEST_TIMEOUT_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(500).max(120_000).default(20_000)
  ),
  NEXT_PUBLIC_DEV_USER_ID: OptionalUuidSchema,
});

export interface WebConfig {
  apiBaseUrl: string;
  patchSyncDebounceMs: number;
  maxPatchBytes: number;
  requestTimeoutMs: number;
  devUserId?: string;
}

export function loadWebConfig(rawEnv?: Record<string, string | undefined>): WebConfig {
  const source = rawEnv ?? {
    NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
    NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS: process.env.NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS,
    NEXT_PUBLIC_MAX_PATCH_BYTES: process.env.NEXT_PUBLIC_MAX_PATCH_BYTES,
    NEXT_PUBLIC_REQUEST_TIMEOUT_MS: process.env.NEXT_PUBLIC_REQUEST_TIMEOUT_MS,
    NEXT_PUBLIC_DEV_USER_ID: process.env.NEXT_PUBLIC_DEV_USER_ID,
  };

  const parsed = RawWebEnvSchema.parse(source);
  return {
    apiBaseUrl: parsed.NEXT_PUBLIC_API_BASE_URL,
    patchSyncDebounceMs: parsed.NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS,
    maxPatchBytes: parsed.NEXT_PUBLIC_MAX_PATCH_BYTES,
    requestTimeoutMs: parsed.NEXT_PUBLIC_REQUEST_TIMEOUT_MS,
    ...(parsed.NEXT_PUBLIC_DEV_USER_ID ? { devUserId: parsed.NEXT_PUBLIC_DEV_USER_ID } : {}),
  };
}
