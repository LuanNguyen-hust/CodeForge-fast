import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChallengeFile } from '@codeforge/shared-types';
import { NotFoundError, ValidationError } from '../errors/app-error';

export interface IChallengeFileProvider {
  loadFiles(slug: string, bannedPaths: string[]): Promise<ChallengeFile[]>;
}

const SAFE_SLUG_REGEX = /^[a-zA-Z0-9_-]{1,120}$/;

export const DEFAULT_EXCLUDED_ENTRY_PREFIXES: readonly string[] = [
  'hidden_tests/',
  '.git/',
  '.venv/',
  '__pycache__/',
  '.pytest_cache/',
  'node_modules/',
  'build/',
  'canonical.patch',
  'manifest.json',
  'rubric.json',
  'verification/',
  'uv.lock',
  '.gitignore',
];

function normalizeRelPattern(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '');
}

function matchesPrefix(relPath: string, prefixes: readonly string[]): boolean {
  const normRel = normalizeRelPattern(relPath);
  const segments = normRel.split('/');
  for (const rawPrefix of prefixes) {
    const prefix = normalizeRelPattern(rawPrefix);
    if (!prefix) continue;
    const isDirRule = prefix.endsWith('/');
    const trimmed = isDirRule ? prefix.slice(0, -1) : prefix;
    if (!trimmed) continue;

    // Exact or directory-prefix match from challenge root
    if (normRel === trimmed || normRel.startsWith(`${trimmed}/`)) {
      return true;
    }

    // Segment-level exclusion for internal directories like nested src/__pycache__ or *.pyc
    if (
      !trimmed.includes('/') &&
      (trimmed === '__pycache__' ||
        trimmed === '.pytest_cache' ||
        trimmed === 'node_modules' ||
        trimmed === '.git' ||
        trimmed === '.venv') &&
      segments.includes(trimmed)
    ) {
      return true;
    }
  }
  return false;
}

export class FilesystemChallengeFileProvider implements IChallengeFileProvider {
  private readonly challengesRoot: string;
  private readonly excludedPrefixes: readonly string[];

  constructor(
    challengesRoot: string,
    excludedPrefixes: readonly string[] = DEFAULT_EXCLUDED_ENTRY_PREFIXES
  ) {
    this.challengesRoot = path.resolve(challengesRoot);
    this.excludedPrefixes = excludedPrefixes;
  }

  async loadFiles(slug: string, bannedPaths: string[]): Promise<ChallengeFile[]> {
    if (!SAFE_SLUG_REGEX.test(slug)) {
      throw new ValidationError('Invalid challenge slug');
    }

    const challengeDir = path.resolve(this.challengesRoot, slug);
    const relToRoot = path.relative(this.challengesRoot, challengeDir);
    if (!relToRoot || relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
      throw new ValidationError('Invalid challenge path');
    }

    let realRootDir: string;
    let realChallengeDir: string;
    try {
      realRootDir = await fs.realpath(this.challengesRoot);
      const stat = await fs.stat(challengeDir);
      if (!stat.isDirectory()) {
        throw new NotFoundError(`Challenge files not found for '${slug}'`);
      }
      realChallengeDir = await fs.realpath(challengeDir);
    } catch (err) {
      if (err instanceof NotFoundError) throw err;
      throw new NotFoundError(`Challenge files not found for '${slug}'`);
    }

    const realRel = path.relative(realRootDir, realChallengeDir);
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new ValidationError('Invalid challenge symlink escape detected');
    }

    const files: ChallengeFile[] = [];
    await this.walkDirectory(realChallengeDir, realChallengeDir, bannedPaths, files);
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return files;
  }

  private async walkDirectory(
    rootRealDir: string,
    currentDir: string,
    bannedPaths: readonly string[],
    out: ChallengeFile[]
  ): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      // Never follow symlinks inside challenge repositories.
      if (entry.isSymbolicLink()) {
        continue;
      }
      const absPath = path.join(currentDir, entry.name);
      const relPath = path.relative(rootRealDir, absPath).split(path.sep).join('/');

      if (entry.name.endsWith('.pyc') || matchesPrefix(relPath, this.excludedPrefixes)) {
        continue;
      }

      if (entry.isDirectory()) {
        await this.walkDirectory(rootRealDir, absPath, bannedPaths, out);
      } else if (entry.isFile()) {
        const content = await fs.readFile(absPath, 'utf8');
        out.push({
          path: relPath,
          content,
          readOnly: matchesPrefix(relPath, bannedPaths),
        });
      }
    }
  }
}
