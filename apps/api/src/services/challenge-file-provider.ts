import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChallengeFile } from '@codeforge/shared-types';
import { NotFoundError, ValidationError } from '../errors/app-error';

export interface IChallengeFileProvider {
  loadFiles(slug: string, bannedPaths: string[]): Promise<ChallengeFile[]>;
}

const SAFE_SLUG_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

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

function matchesPrefix(relPath: string, prefixes: readonly string[]): boolean {
  for (const prefix of prefixes) {
    if (!prefix) continue;
    if (prefix.endsWith('/')) {
      const dir = prefix.slice(0, -1);
      if (relPath === dir || relPath.startsWith(prefix)) {
        return true;
      }
    } else if (relPath === prefix || relPath.startsWith(`${prefix}/`)) {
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

    let realChallengeDir: string;
    try {
      const stat = await fs.stat(challengeDir);
      if (!stat.isDirectory()) {
        throw new NotFoundError(`Challenge files not found for '${slug}'`);
      }
      realChallengeDir = await fs.realpath(challengeDir);
    } catch (err) {
      if (err instanceof NotFoundError) throw err;
      throw new NotFoundError(`Challenge files not found for '${slug}'`);
    }

    const files: ChallengeFile[] = [];
    await this.walkDirectory(realChallengeDir, realChallengeDir, bannedPaths, files);
    files.sort((a, b) => a.path.localeCompare(b.path));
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

      if (matchesPrefix(relPath, this.excludedPrefixes)) {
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
