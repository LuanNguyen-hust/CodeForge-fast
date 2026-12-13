// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChallengeSummary } from '@codeforge/shared-types';
import { ChallengeCatalog } from '../src/components/catalog/ChallengeCatalog';
import { ThemeProvider } from '../src/hooks/use-theme';
import type { ICodeForgeApiClient } from '../src/lib/api-client';

function makeChallengeList(): ChallengeSummary[] {
  return [
    {
      id: 'ch-1',
      slug: 'py-order-leak',
      title: 'Fix Connection Pool Starvation in Order Service',
      difficulty: 'HARD',
      language: 'python',
      bannedPaths: ['hidden_tests/', 'pyproject.toml'],
      createdAt: '2026-12-06T00:00:00.000Z',
    },
    {
      id: 'ch-2',
      slug: 'cpp-lock-order-deadlock',
      title: 'Resolve Lock-Order Inversion in Ledger Transfer Engine',
      difficulty: 'STAFF',
      language: 'cpp',
      bannedPaths: ['hidden_tests/', 'CMakeLists.txt'],
      createdAt: '2026-12-06T00:00:00.000Z',
    },
  ];
}

function makeStubClient(overrides?: Partial<ICodeForgeApiClient>): ICodeForgeApiClient {
  return {
    listChallenges: vi.fn(async () => makeChallengeList()),
    getChallenge: vi.fn(),
    createSession: vi.fn(),
    getSession: vi.fn(),
    syncPatch: vi.fn(),
    runPublicTests: vi.fn(),
    submitSolution: vi.fn(),
    ...overrides,
  };
}

describe('ChallengeCatalog', () => {
  afterEach(() => {
    cleanup();
    if (typeof window.localStorage?.clear === 'function') {
      window.localStorage.clear();
    }
    document.documentElement.removeAttribute('data-theme');
  });

  it('shows loading shimmer while fetching, renders cards, and switches B2C/B2B mode links', async () => {
    let resolveList!: (items: ChallengeSummary[]) => void;
    const apiClient = makeStubClient({
      listChallenges: vi.fn(
        () =>
          new Promise<ChallengeSummary[]>((resolve) => {
            resolveList = resolve;
          })
      ),
    });

    render(
      <ThemeProvider>
        <ChallengeCatalog apiClient={apiClient} />
      </ThemeProvider>
    );

    expect(screen.getByLabelText('Loading challenges')).toHaveAttribute('aria-busy', 'true');

    resolveList(makeChallengeList());

    await waitFor(() => {
      expect(
        screen.getByText('Fix Connection Pool Starvation in Order Service')
      ).toBeInTheDocument();
    });

    const linksB2c = screen.getAllByRole('link', { name: /Open Workspace/i });
    expect(linksB2c[0]).toHaveAttribute('href', '/workspace/py-order-leak?mode=B2C_TRAIN');
    expect(linksB2c[1]).toHaveAttribute(
      'href',
      '/workspace/cpp-lock-order-deadlock?mode=B2C_TRAIN'
    );

    // Switch to Assessment (B2B)
    fireEvent.click(screen.getByRole('button', { name: 'Assessment (B2B)' }));
    const linksB2b = screen.getAllByRole('link', { name: /Open Workspace/i });
    expect(linksB2b[0]).toHaveAttribute('href', '/workspace/py-order-leak?mode=B2B_OA');
    expect(screen.getAllByText('Timed OA Mode')).toHaveLength(2);
  });

  it('filters by whitespace-trimmed query, language, difficulty, and resets empty filter state', async () => {
    const apiClient = makeStubClient();

    render(
      <ThemeProvider>
        <ChallengeCatalog apiClient={apiClient} />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('py-order-leak')).toBeInTheDocument();
    });

    // Whitespace-only query keeps all cards
    const search = screen.getByLabelText('Search challenges');
    fireEvent.change(search, { target: { value: '   ' } });
    expect(screen.getByText('py-order-leak')).toBeInTheDocument();
    expect(screen.getByText('cpp-lock-order-deadlock')).toBeInTheDocument();

    // Language filter
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'cpp' } });
    expect(screen.queryByText('py-order-leak')).not.toBeInTheDocument();
    expect(screen.getByText('cpp-lock-order-deadlock')).toBeInTheDocument();

    // Conflicting difficulty filter shows empty state
    fireEvent.change(screen.getByLabelText('Difficulty'), { target: { value: 'HARD' } });
    expect(screen.getByText('No challenges match your filters')).toBeInTheDocument();

    // Reset Filters restores full grid
    fireEvent.click(screen.getByRole('button', { name: 'Reset Filters' }));
    expect(screen.getByText('py-order-leak')).toBeInTheDocument();
    expect(screen.getByText('cpp-lock-order-deadlock')).toBeInTheDocument();
  });

  it('renders accessible error alert with retry and handles empty API list + theme toggle', async () => {
    const listChallenges = vi
      .fn<ICodeForgeApiClient['listChallenges']>()
      .mockRejectedValueOnce(new Error('Control plane unreachable'))
      .mockResolvedValueOnce([]);
    const apiClient = makeStubClient({ listChallenges });

    render(
      <ThemeProvider>
        <ChallengeCatalog apiClient={apiClient} />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Control plane unreachable');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.getByText('No challenges available')).toBeInTheDocument();
    });

    // Theme toggle flips data-theme between dark and light
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    fireEvent.click(screen.getByRole('button', { name: 'Toggle color theme' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('renders API-driven brief metadata for arbitrary EASY challenges and filters by Easy difficulty', async () => {
    const customEasy: ChallengeSummary = {
      id: 'ch-easy-1',
      slug: 'py-whitespace-coupon',
      title: 'Trim Whitespace in Coupon Parser',
      difficulty: 'EASY',
      language: 'python',
      bannedPaths: ['hidden_tests/'],
      brief: {
        estimatedMinutes: 12,
        symptomPreview: 'Untrimmed coupon codes fail case-insensitive lookups.',
        summary: 'Normalize input before lookup.',
        observedSymptoms: ['Leading spaces reject valid coupons.'],
        constraints: ['Keep signature intact.'],
      },
      createdAt: '2026-12-06T00:00:00.000Z',
    };

    const apiClient = makeStubClient({
      listChallenges: vi.fn(async () => [...makeChallengeList(), customEasy]),
    });

    render(
      <ThemeProvider>
        <ChallengeCatalog apiClient={apiClient} />
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(
        screen.getByText('Untrimmed coupon codes fail case-insensitive lookups.')
      ).toBeInTheDocument();
    });
    expect(screen.getByText('~12 min')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Difficulty'), { target: { value: 'EASY' } });
    expect(screen.getByText('py-whitespace-coupon')).toBeInTheDocument();
    expect(screen.queryByText('py-order-leak')).not.toBeInTheDocument();
  });
});
