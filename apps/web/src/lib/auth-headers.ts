import { FetchCodeForgeApiClient } from './api-client';
import { loadWebConfig, type WebConfig } from './config';

export const AUTH_TOKEN_STORAGE_KEY = 'codeforge_auth_token';
export const DEV_USER_ID_STORAGE_KEY = 'codeforge_dev_user_id';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeReadStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private browsing restrictions.
  }
}

function generateUuidFallback(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return '11111111-1111-4111-8111-111111111111';
}

/**
 * Resolves auth headers for API requests:
 * 1. Stored Bearer token (`Authorization: Bearer <token>`) takes precedence.
 * 2. In browser dev mode, falls back to configured or locally persisted UUID via `X-User-Id`
 *    (ignored by production API when `ALLOW_DEV_USER_HEADER=false`, failing closed with 401).
 */
export function resolveClientAuthHeaders(configuredDevUserId?: string): Record<string, string> {
  if (typeof window === 'undefined') {
    return configuredDevUserId ? { 'X-User-Id': configuredDevUserId } : {};
  }

  const token = safeReadStorage(AUTH_TOKEN_STORAGE_KEY);
  if (token && token.trim().length > 0) {
    return { Authorization: `Bearer ${token.trim()}` };
  }

  if (configuredDevUserId && UUID_RE.test(configuredDevUserId.trim())) {
    return { 'X-User-Id': configuredDevUserId.trim() };
  }

  const storedDevId = safeReadStorage(DEV_USER_ID_STORAGE_KEY);
  if (storedDevId && UUID_RE.test(storedDevId.trim())) {
    return { 'X-User-Id': storedDevId.trim() };
  }

  const generated = generateUuidFallback();
  safeWriteStorage(DEV_USER_ID_STORAGE_KEY, generated);
  return { 'X-User-Id': generated };
}

export function createDefaultApiClient(config?: WebConfig): FetchCodeForgeApiClient {
  const cfg = config ?? loadWebConfig();
  return new FetchCodeForgeApiClient({
    baseUrl: cfg.apiBaseUrl,
    timeoutMs: cfg.requestTimeoutMs,
    getAuthHeaders: () => resolveClientAuthHeaders(cfg.devUserId),
  });
}
