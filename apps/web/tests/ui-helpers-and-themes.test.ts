import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExecutionStatus } from '@codeforge/shared-types';
import {
  AUTH_TOKEN_STORAGE_KEY,
  DEV_USER_ID_STORAGE_KEY,
  resolveClientAuthHeaders,
} from '../src/lib/auth-headers';
import { getChallengePresentation } from '../src/lib/challenge-metadata';
import {
  classifyDiffLine,
  formatCpuUs,
  formatFileLanguage,
  formatLanguageLabel,
  formatMemoryKb,
  formatSignedDelta,
  formatSyncStatusLabel,
  formatTimer,
  getDifficultyPillClass,
  getExecutionStatusPillClass,
} from '../src/lib/formatters';
import {
  CODEFORGE_DARK_THEME,
  CODEFORGE_DARK_THEME_NAME,
  CODEFORGE_LIGHT_THEME,
  CODEFORGE_LIGHT_THEME_NAME,
  registerCodeForgeMonacoThemes,
} from '../src/lib/monaco-theme';

describe('formatters', () => {
  it('formats language labels and file extensions consistently', () => {
    expect(formatLanguageLabel('python')).toBe('Python');
    expect(formatLanguageLabel('cpp')).toBe('C++20');
    expect(formatLanguageLabel('c++')).toBe('C++20');
    expect(formatLanguageLabel('typescript')).toBe('TypeScript');
    expect(formatLanguageLabel('rust')).toBe('Rust');
    expect(formatLanguageLabel('')).toBe('Plain Text');

    expect(formatFileLanguage('src/order_service.py')).toBe('Python');
    expect(formatFileLanguage('src/engine/transfer.cpp')).toBe('C++20');
    expect(formatFileLanguage('include/account.hpp')).toBe('C++20');
    expect(formatFileLanguage('apps/web/page.tsx')).toBe('TypeScript');
    expect(formatFileLanguage('scripts/copy.js')).toBe('JavaScript');
    expect(formatFileLanguage('pyproject.toml')).toBe('TOML');
    expect(formatFileLanguage('CMakeLists.txt')).toBe('CMake');
    expect(formatFileLanguage('manifest.json')).toBe('JSON');
    expect(formatFileLanguage('README.md')).toBe('Markdown');
    expect(formatFileLanguage('unknown.xyz')).toBe('Plain Text');
    expect(formatFileLanguage(null)).toBe('Plain Text');
  });

  it('maps difficulty and execution verdict pill classes', () => {
    expect(getDifficultyPillClass('EASY')).toBe('pill-easy');
    expect(getDifficultyPillClass('MEDIUM')).toBe('pill-medium');
    expect(getDifficultyPillClass(' hard ')).toBe('pill-hard');
    expect(getDifficultyPillClass('STAFF')).toBe('pill-staff');

    expect(getExecutionStatusPillClass(ExecutionStatus.PASSED)).toBe('pill-pass');
    expect(getExecutionStatusPillClass(ExecutionStatus.TIME_LIMIT_EXCEEDED)).toBe('pill-warn');
    expect(getExecutionStatusPillClass(ExecutionStatus.FAILED)).toBe('pill-fail');
    expect(getExecutionStatusPillClass(ExecutionStatus.AST_VIOLATION)).toBe('pill-fail');
    expect(getExecutionStatusPillClass(ExecutionStatus.MEMORY_LIMIT_EXCEEDED)).toBe('pill-fail');
  });

  it('formats memory, CPU, timers, sync status, signed deltas, and diff lines across boundaries', () => {
    expect(formatMemoryKb(0)).toBe('—');
    expect(formatMemoryKb(-10)).toBe('—');
    expect(formatMemoryKb(Number.NaN)).toBe('—');
    expect(formatMemoryKb(42356)).toBe('41.4 MB');

    expect(formatCpuUs(0)).toBe('—');
    expect(formatCpuUs(-1)).toBe('—');
    expect(formatCpuUs(15_000)).toBe('15 ms');
    expect(formatCpuUs(1_108_712)).toBe('1.11 s');

    expect(formatTimer(0)).toBe('00:00');
    expect(formatTimer(-5)).toBe('00:00');
    expect(formatTimer(65)).toBe('01:05');
    expect(formatTimer(2100)).toBe('35:00');

    expect(formatSyncStatusLabel('idle', 0)).toBe('Synced · Baseline');
    expect(formatSyncStatusLabel('pending', 100)).toBe('Unsaved edits…');
    expect(formatSyncStatusLabel('syncing', 100)).toBe('Syncing patch…');
    expect(formatSyncStatusLabel('synced', 0)).toBe('Synced · Baseline');
    expect(formatSyncStatusLabel('synced', 248)).toBe('Synced · 248 B');
    expect(formatSyncStatusLabel('error', 248)).toBe('Sync failed — retry on Run');

    expect(formatSignedDelta(-3)).toBe('-3');
    expect(formatSignedDelta(0)).toBe('0');
    expect(formatSignedDelta(4)).toBe('+4');

    expect(classifyDiffLine('diff --git a/x b/x')).toBe('meta');
    expect(classifyDiffLine('--- a/x')).toBe('meta');
    expect(classifyDiffLine('+++ b/x')).toBe('meta');
    expect(classifyDiffLine('@@ -1,2 +1,3 @@')).toBe('hunk');
    expect(classifyDiffLine('+added')).toBe('add');
    expect(classifyDiffLine('-removed')).toBe('del');
    expect(classifyDiffLine(' unchanged')).toBe('context');
  });
});

describe('challenge-metadata', () => {
  it('prefers API-provided brief verbatim for any challenge slug and uses clean fallback only when absent', () => {
    const apiBrief = {
      estimatedMinutes: 20,
      symptomPreview: 'API-provided preview for brand new challenge.',
      summary: 'API-provided detailed root-cause summary.',
      observedSymptoms: ['Symptom from manifest.json'],
      constraints: ['Constraint from manifest.json'],
    };

    const withApiBrief = getChallengePresentation({
      id: 'ch-1',
      slug: 'brand-new-challenge',
      title: 'Brand New Challenge',
      difficulty: 'EASY',
      language: 'python',
      bannedPaths: ['hidden_tests/'],
      brief: apiBrief,
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    expect(withApiBrief).toEqual(apiBrief);

    // Without API brief, even py-order-leak falls back dynamically (no hardcoded frontend slug map)
    const withoutApiBrief = getChallengePresentation({
      id: 'ch-2',
      slug: 'py-order-leak',
      title: 'Fix Connection Pool Starvation in Order Service',
      difficulty: 'HARD',
      language: 'python',
      bannedPaths: ['hidden_tests/', 'pyproject.toml'],
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    expect(withoutApiBrief.estimatedMinutes).toBe(35);
    expect(withoutApiBrief.summary).toContain('Fix Connection Pool Starvation in Order Service');
    expect(withoutApiBrief.symptomPreview).toContain('Python');
    expect(withoutApiBrief.constraints.join(' ')).toContain('hidden_tests/');
  });
});

describe('resolveClientAuthHeaders', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
    });
  });

  it('handles SSR and browser Bearer / X-User-Id priority cleanly', () => {
    Object.defineProperty(globalThis, 'window', {
      value: undefined,
      configurable: true,
    });
    expect(resolveClientAuthHeaders()).toEqual({});
    expect(
      resolveClientAuthHeaders('11111111-1111-4111-8111-111111111111')
    ).toEqual({
      'X-User-Id': '11111111-1111-4111-8111-111111111111',
    });

    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      value: {
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, v),
        },
      },
      configurable: true,
    });

    // Generates and persists a UUID when neither token nor configured UUID is present
    const generatedHeaders = resolveClientAuthHeaders();
    expect(generatedHeaders['X-User-Id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(storage.get(DEV_USER_ID_STORAGE_KEY)).toBe(generatedHeaders['X-User-Id']);

    // Configured devUserId overrides localStorage dev UUID
    expect(
      resolveClientAuthHeaders('22222222-2222-4222-8222-222222222222')
    ).toEqual({
      'X-User-Id': '22222222-2222-4222-8222-222222222222',
    });

    // Bearer token takes priority over everything else
    storage.set(AUTH_TOKEN_STORAGE_KEY, 'jwt.payload.sig');
    expect(
      resolveClientAuthHeaders('22222222-2222-4222-8222-222222222222')
    ).toEqual({
      Authorization: 'Bearer jwt.payload.sig',
    });
  });
});

describe('monaco-theme', () => {
  it('defines exact Design System colors and registers themes idempotently', () => {
    expect(CODEFORGE_DARK_THEME.colors['editor.background']).toBe('#0d0d0d');
    expect(CODEFORGE_DARK_THEME.colors['editorGutter.background']).toBe('#111111');
    expect(CODEFORGE_DARK_THEME.rules.find((r) => r.token === 'string')?.foreground).toBe(
      '5ec48e'
    );
    expect(CODEFORGE_DARK_THEME.rules.find((r) => r.token === 'keyword')?.foreground).toBe(
      'c297e6'
    );
    expect(CODEFORGE_DARK_THEME.rules.find((r) => r.token === 'type')?.foreground).toBe(
      'dfb25e'
    );
    expect(
      CODEFORGE_DARK_THEME.rules.find((r) => r.token === 'meta.decorator')?.foreground
    ).toBe('e07b81');

    expect(CODEFORGE_LIGHT_THEME.colors['editor.background']).toBe('#f5f5f5');
    expect(CODEFORGE_LIGHT_THEME.colors['editorGutter.background']).toBe('#ededed');
    expect(CODEFORGE_LIGHT_THEME.rules.find((r) => r.token === 'string')?.foreground).toBe(
      '058a4b'
    );
    expect(CODEFORGE_LIGHT_THEME.rules.find((r) => r.token === 'keyword')?.foreground).toBe(
      '7e22ce'
    );
    expect(CODEFORGE_LIGHT_THEME.rules.find((r) => r.token === 'type')?.foreground).toBe(
      'b86200'
    );
    expect(
      CODEFORGE_LIGHT_THEME.rules.find((r) => r.token === 'meta.decorator')?.foreground
    ).toBe('d92638');

    const defineTheme = vi.fn();
    const fakeMonaco = { editor: { defineTheme } };

    registerCodeForgeMonacoThemes(fakeMonaco);
    registerCodeForgeMonacoThemes(fakeMonaco);

    expect(defineTheme).toHaveBeenCalledTimes(2);
    expect(defineTheme).toHaveBeenCalledWith(CODEFORGE_DARK_THEME_NAME, CODEFORGE_DARK_THEME);
    expect(defineTheme).toHaveBeenCalledWith(
      CODEFORGE_LIGHT_THEME_NAME,
      CODEFORGE_LIGHT_THEME
    );
  });
});
