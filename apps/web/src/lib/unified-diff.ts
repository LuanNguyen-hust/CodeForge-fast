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

function normalizePath(relPath: string): string {
  return relPath.replace(/^\/+/, '');
}

function formatSingleFileGitDiff(file: DiffFileInput): {
  patchText: string;
  added: number;
  removed: number;
} | null {
  if (file.originalContent === file.content) {
    return null;
  }

  const normPath = normalizePath(file.path);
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
    lines.push(
      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`
    );
    for (const line of hunk.lines) {
      lines.push(line);
      if (line.startsWith('+') && !line.startsWith('+++')) {
        added += 1;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        removed += 1;
      }
    }
  }

  return {
    patchText: `${lines.join('\n')}\n`,
    added,
    removed,
  };
}

export function generateUnifiedDiff(files: readonly DiffFileInput[]): string {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const chunks: string[] = [];

  for (const file of sorted) {
    const formatted = formatSingleFileGitDiff(file);
    if (formatted) {
      chunks.push(formatted.patchText);
    }
  }

  return chunks.join('');
}

export function computeDiffStats(files: readonly DiffFileInput[]): DiffStats {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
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

  const fullPatch = chunks.join('');
  const patchBytes =
    fullPatch.length > 0 ? new TextEncoder().encode(fullPatch).byteLength : 0;

  return {
    modifiedFileCount,
    linesAdded,
    linesRemoved,
    patchBytes,
  };
}

function stripGitDiffPrefix(rawName: string | undefined, prefix: 'a/' | 'b/'): string {
  if (!rawName || rawName === '/dev/null') {
    return '';
  }
  const withoutTimestamp = rawName.split('\t')[0].trim();
  return withoutTimestamp.startsWith(prefix)
    ? withoutTimestamp.slice(prefix.length)
    : withoutTimestamp;
}

export function applyUnifiedPatchToBuffers(
  baselineFiles: readonly { path: string; content: string }[],
  gitPatch: string
): PatchApplicationResult {
  const files: Record<string, string> = {};
  for (const file of baselineFiles) {
    files[file.path] = file.content;
  }

  if (gitPatch.trim().length === 0) {
    return { files, failedPaths: [] };
  }

  const parsedPatches = parsePatch(gitPatch);
  const failedPaths: string[] = [];

  for (const filePatch of parsedPatches) {
    const targetPath =
      stripGitDiffPrefix(filePatch.newFileName, 'b/') ||
      stripGitDiffPrefix(filePatch.oldFileName, 'a/');

    if (!targetPath || !(targetPath in files)) {
      if (targetPath) {
        failedPaths.push(targetPath);
      }
      continue;
    }

    const applied = applyPatch(files[targetPath], filePatch);
    if (applied === false) {
      failedPaths.push(targetPath);
    } else {
      files[targetPath] = applied;
    }
  }

  return { files, failedPaths };
}
