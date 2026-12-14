import { applyPatch, parsePatch, structuredPatch } from 'diff';

export interface DiffFileInput {
  path: string;
  originalContent: string;
  content: string;
}

export interface DiffStats {
  modifiedFileCount: number;
  linesAdded: number;
  linesRemoved: number;
  patchBytes: number;
}

export interface PatchApplicationResult {
  files: Record<string, string>;
  failedPaths: string[];
}

interface FormattedSingleFileDiff {
  patchText: string;
  added: number;
  removed: number;
}

const textEncoder = new TextEncoder();
const MAX_SINGLE_DIFF_CACHE_ENTRIES = 256;
const singleDiffCache = new Map<string, FormattedSingleFileDiff | null>();

function normalizePath(relPath: string): string {
  return relPath.replace(/^\/+/, '');
}

function comparePathsCodepoint(a: { path: string }, b: { path: string }): number {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

function formatSingleFileGitDiff(file: DiffFileInput): FormattedSingleFileDiff | null {
  if (file.originalContent === file.content) {
    return null;
  }

  const normPath = normalizePath(file.path);
  const cacheKey = `${normPath}\0${file.originalContent}\0${file.content}`;
  if (singleDiffCache.has(cacheKey)) {
    return singleDiffCache.get(cacheKey) ?? null;
  }

  const parsed = structuredPatch(
    `a/${normPath}`,
    `b/${normPath}`,
    file.originalContent,
    file.content,
    undefined,
    undefined,
    { context: 3 }
  );

  if (parsed.hunks.length === 0) {
    singleDiffCache.set(cacheKey, null);
    return null;
  }

  const lines: string[] = [
    `diff --git a/${normPath} b/${normPath}`,
    `--- a/${normPath}`,
    `+++ b/${normPath}`,
  ];

  let added = 0;
  let removed = 0;

  for (const hunk of parsed.hunks) {
    const oldStart = hunk.oldLines === 0 ? Math.max(0, hunk.oldStart - 1) : hunk.oldStart;
    const newStart = hunk.newLines === 0 ? Math.max(0, hunk.newStart - 1) : hunk.newStart;
    lines.push(`@@ -${oldStart},${hunk.oldLines} +${newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      lines.push(line);
      if (line.startsWith('+')) {
        added += 1;
      } else if (line.startsWith('-')) {
        removed += 1;
      }
    }
  }

  const result: FormattedSingleFileDiff = {
    patchText: `${lines.join('\n')}\n`,
    added,
    removed,
  };
  if (singleDiffCache.size >= MAX_SINGLE_DIFF_CACHE_ENTRIES) {
    const oldestKey = singleDiffCache.keys().next().value;
    if (oldestKey !== undefined) {
      singleDiffCache.delete(oldestKey);
    }
  }
  singleDiffCache.set(cacheKey, result);
  return result;
}

export function generateUnifiedDiffWithStats(files: readonly DiffFileInput[]): {
  patch: string;
  stats: DiffStats;
} {
  const sorted = [...files].sort(comparePathsCodepoint);
  let modifiedFileCount = 0;
  let linesAdded = 0;
  let linesRemoved = 0;
  const chunks: string[] = [];

  for (const file of sorted) {
    const formatted = formatSingleFileGitDiff(file);
    if (formatted) {
      modifiedFileCount += 1;
      linesAdded += formatted.added;
      linesRemoved += formatted.removed;
      chunks.push(formatted.patchText);
    }
  }

  const patch = chunks.join('');
  const patchBytes = patch.length > 0 ? textEncoder.encode(patch).byteLength : 0;

  return {
    patch,
    stats: {
      modifiedFileCount,
      linesAdded,
      linesRemoved,
      patchBytes,
    },
  };
}

export function generateUnifiedDiff(files: readonly DiffFileInput[]): string {
  return generateUnifiedDiffWithStats(files).patch;
}

export function computeDiffStats(files: readonly DiffFileInput[]): DiffStats {
  return generateUnifiedDiffWithStats(files).stats;
}

function stripGitDiffPrefix(rawName: string | undefined, prefix: 'a/' | 'b/'): string {
  if (!rawName || rawName === '/dev/null') {
    return '';
  }
  const withoutTimestamp = rawName.split('\t')[0].trim();
  const stripped = withoutTimestamp.startsWith(prefix)
    ? withoutTimestamp.slice(prefix.length)
    : withoutTimestamp;
  return normalizePath(stripped);
}

export function applyUnifiedPatchToBuffers(
  baselineFiles: readonly { path: string; content: string }[],
  gitPatch: string
): PatchApplicationResult {
  const files: Record<string, string> = {};
  for (const file of baselineFiles) {
    files[normalizePath(file.path)] = file.content;
  }

  if (gitPatch.trim().length === 0) {
    return { files, failedPaths: [] };
  }

  let parsedPatches: ReturnType<typeof parsePatch>;
  try {
    parsedPatches = parsePatch(gitPatch);
  } catch {
    return { files, failedPaths: ['patch'] };
  }

  const failedPaths: string[] = [];
  let appliedAnyTarget = false;

  for (const filePatch of parsedPatches) {
    const targetPath =
      stripGitDiffPrefix(filePatch.newFileName, 'b/') ||
      stripGitDiffPrefix(filePatch.oldFileName, 'a/');

    if (!targetPath) {
      continue;
    }
    appliedAnyTarget = true;

    if (!(targetPath in files)) {
      failedPaths.push(targetPath);
      continue;
    }

    const applied = applyPatch(files[targetPath], filePatch);
    if (applied === false) {
      failedPaths.push(targetPath);
    } else {
      files[targetPath] = applied;
    }
  }

  if (!appliedAnyTarget) {
    failedPaths.push('patch');
  }

  return { files, failedPaths };
}
