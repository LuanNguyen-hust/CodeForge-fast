'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import type { ChallengeSummary, SessionMode } from '@codeforge/shared-types';
import { ApiClientError, type ICodeForgeApiClient } from '../../lib/api-client';
import { createDefaultApiClient } from '../../lib/auth-headers';
import { getChallengePresentation } from '../../lib/challenge-metadata';
import { formatLanguageLabel, getDifficultyPillClass } from '../../lib/formatters';
import { ThemeToggleButton } from '../ThemeToggleButton';

export interface ChallengeCatalogProps {
  apiClient?: ICodeForgeApiClient;
}

const BASE_LANGUAGE_OPTIONS = ['python', 'cpp'];

export function ChallengeCatalog({ apiClient }: ChallengeCatalogProps) {
  const client = useMemo(() => apiClient ?? createDefaultApiClient(), [apiClient]);

  const [challenges, setChallenges] = useState<ChallengeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const [sessionMode, setSessionMode] = useState<SessionMode>('B2C_TRAIN');
  const [searchQuery, setSearchQuery] = useState('');
  const [languageFilter, setLanguageFilter] = useState('ALL');
  const [difficultyFilter, setDifficultyFilter] = useState('ALL');

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    setLoading(true);
    setError(null);

    client
      .listChallenges(controller.signal)
      .then((items) => {
        if (cancelled) return;
        setChallenges(items);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.code === 'REQUEST_ABORTED') {
          return;
        }
        setError(err instanceof Error ? err.message : 'Failed to load challenges');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [client, retryCount]);

  const languageOptions = useMemo(() => {
    const seen = new Set(BASE_LANGUAGE_OPTIONS);
    for (const ch of challenges) {
      const norm = ch.language.trim().toLowerCase();
      if (norm) seen.add(norm);
    }
    return Array.from(seen);
  }, [challenges]);

  const filteredChallenges = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return challenges.filter((ch) => {
      if (languageFilter !== 'ALL' && ch.language.toLowerCase() !== languageFilter) {
        return false;
      }
      if (difficultyFilter !== 'ALL' && ch.difficulty !== difficultyFilter) {
        return false;
      }
      if (q) {
        const presentation = getChallengePresentation(ch);
        const langLabel = formatLanguageLabel(ch.language);
        const haystack =
          `${ch.title} ${ch.slug} ${langLabel} ${presentation.symptomPreview}`.toLowerCase();
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [challenges, difficultyFilter, languageFilter, searchQuery]);

  const handleResetFilters = () => {
    setSearchQuery('');
    setLanguageFilter('ALL');
    setDifficultyFilter('ALL');
  };

  return (
    <div className="catalog-view">
      <header className="catalog-header">
        <div className="catalog-header-inner">
          <div className="brand-lockup">
            <span className="brand-mark" aria-hidden="true">
              &lt;/&gt;
            </span>
            <span className="brand-name">CodeForge</span>
          </div>

          <div className="catalog-header-controls">
            <div className="segmented" role="group" aria-label="Session Mode">
              <button
                type="button"
                className={`seg-btn ${sessionMode === 'B2C_TRAIN' ? 'active' : ''}`}
                aria-pressed={sessionMode === 'B2C_TRAIN'}
                onClick={() => setSessionMode('B2C_TRAIN')}
              >
                Training (B2C)
              </button>
              <button
                type="button"
                className={`seg-btn ${sessionMode === 'B2B_OA' ? 'active' : ''}`}
                aria-pressed={sessionMode === 'B2B_OA'}
                onClick={() => setSessionMode('B2B_OA')}
              >
                Assessment (B2B)
              </button>
            </div>
            <ThemeToggleButton />
          </div>
        </div>
      </header>

      <main className="catalog-main">
        <section className="catalog-hero">
          <p className="eyebrow">Multi-File Repository Debugging</p>
          <h1>Debug real production codebases, not isolated algorithms.</h1>
          <p className="hero-subtitle">
            Navigate multi-file modules, isolate concurrency &amp; resource bugs, inspect AST audits,
            and validate fixes under isolated Linux cgroups v2 execution.
          </p>
        </section>

        <section className="catalog-toolbar" aria-label="Filter challenges">
          <div className="search-wrap">
            <span className="search-icon" aria-hidden="true">
              ⌕
            </span>
            <input
              type="search"
              id="catalog-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search challenges by title, slug, or symptom..."
              aria-label="Search challenges"
              autoComplete="off"
            />
          </div>

          <div className="filter-group">
            <label className="sr-only" htmlFor="filter-language">
              Language
            </label>
            <select
              id="filter-language"
              className="select-input"
              value={languageFilter}
              onChange={(e) => setLanguageFilter(e.target.value)}
            >
              <option value="ALL">All Languages</option>
              {languageOptions.map((lang) => (
                <option key={lang} value={lang}>
                  {formatLanguageLabel(lang)}
                </option>
              ))}
            </select>

            <label className="sr-only" htmlFor="filter-difficulty">
              Difficulty
            </label>
            <select
              id="filter-difficulty"
              className="select-input"
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value)}
            >
              <option value="ALL">All Difficulties</option>
              <option value="EASY">Easy</option>
              <option value="MEDIUM">Medium</option>
              <option value="HARD">Hard</option>
              <option value="STAFF">Staff</option>
            </select>
          </div>
        </section>

        {error && (
          <div className="alert-banner alert-danger" role="alert">
            <div className="alert-content">
              <strong>Failed to load challenges</strong>
              <span>{error}</span>
            </div>
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => setRetryCount((c) => c + 1)}
            >
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <section
            className="catalog-grid"
            aria-busy="true"
            aria-label="Loading challenges"
          >
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="challenge-card challenge-card-skeleton">
                <div className="skel-bar w-40" />
                <div className="skel-bar w-85" />
                <div className="skel-bar w-50" />
                <div className="skel-bar w-90" />
                <div className="skel-bar w-65" />
              </div>
            ))}
          </section>
        ) : !error && challenges.length === 0 ? (
          <section className="empty-state" role="status">
            <h3>No challenges available</h3>
            <p>Seeded challenges could not be found on the control plane.</p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setRetryCount((c) => c + 1)}
            >
              Retry
            </button>
          </section>
        ) : !error && filteredChallenges.length === 0 ? (
          <section className="empty-state" role="status">
            <h3>No challenges match your filters</h3>
            <p>Try clearing your search query or switching language and difficulty filters.</p>
            <button type="button" className="btn btn-secondary" onClick={handleResetFilters}>
              Reset Filters
            </button>
          </section>
        ) : !error ? (
          <section className="catalog-grid" aria-live="polite">
            {filteredChallenges.map((ch) => {
              const presentation = getChallengePresentation(ch);
              const diffClass = getDifficultyPillClass(ch.difficulty);
              const href = `/workspace/${encodeURIComponent(ch.slug)}?mode=${sessionMode}`;
              return (
                <article key={ch.id} className="challenge-card">
                  <div>
                    <div className="card-meta">
                      <div className="card-pills">
                        <span className={`pill ${diffClass}`}>{ch.difficulty}</span>
                        <span className="pill pill-neutral">
                          {formatLanguageLabel(ch.language)}
                        </span>
                      </div>
                      <span className="mono-subtle">~{presentation.estimatedMinutes} min</span>
                    </div>
                    <h2 className="card-title">{ch.title}</h2>
                    <div className="card-slug">{ch.slug}</div>
                    <p className="card-desc">{presentation.symptomPreview}</p>
                  </div>
                  <div className="card-footer">
                    <span className="mono-subtle">
                      {sessionMode === 'B2B_OA' ? 'Timed OA Mode' : 'Training Mode'}
                    </span>
                    <Link href={href} className="btn btn-primary">
                      Open Workspace →
                    </Link>
                  </div>
                </article>
              );
            })}
          </section>
        ) : null}
      </main>
    </div>
  );
}
