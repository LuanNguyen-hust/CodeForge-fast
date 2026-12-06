(function (global) {
  'use strict';

  function splitLines(text) {
    if (!text) return [];
    const normalized = text.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n');
    if (parts.length > 0 && parts[parts.length - 1] === '') {
      parts.pop();
    }
    return parts;
  }

  // Deterministic LCS line diff suitable for browser-side prototype review.
  function computeLineOps(oldText, newText) {
    const a = splitLines(oldText);
    const b = splitLines(newText);
    const n = a.length;
    const m = b.length;

    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push({ type: 'equal', oldLine: i + 1, newLine: j + 1, oldText: a[i], newText: b[j] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'remove', oldLine: i + 1, newLine: null, oldText: a[i], newText: '' });
        i++;
      } else {
        ops.push({ type: 'add', oldLine: null, newLine: j + 1, oldText: '', newText: b[j] });
        j++;
      }
    }
    while (i < n) {
      ops.push({ type: 'remove', oldLine: i + 1, newLine: null, oldText: a[i], newText: '' });
      i++;
    }
    while (j < m) {
      ops.push({ type: 'add', oldLine: null, newLine: j + 1, oldText: '', newText: b[j] });
      j++;
    }
    return ops;
  }

  // Pair adjacent remove/add blocks into side-by-side rows for visual readability.
  function computeSideBySideRows(oldText, newText) {
    const ops = computeLineOps(oldText, newText);
    const rows = [];
    let idx = 0;

    while (idx < ops.length) {
      if (ops[idx].type === 'equal') {
        rows.push({
          leftNum: ops[idx].oldLine,
          leftText: ops[idx].oldText,
          leftKind: 'equal',
          rightNum: ops[idx].newLine,
          rightText: ops[idx].newText,
          rightKind: 'equal',
        });
        idx++;
        continue;
      }

      const removes = [];
      const adds = [];
      while (idx < ops.length && ops[idx].type !== 'equal') {
        if (ops[idx].type === 'remove') removes.push(ops[idx]);
        else adds.push(ops[idx]);
        idx++;
      }

      const len = Math.max(removes.length, adds.length);
      for (let k = 0; k < len; k++) {
        const rem = removes[k] || null;
        const add = adds[k] || null;
        rows.push({
          leftNum: rem ? rem.oldLine : null,
          leftText: rem ? rem.oldText : '',
          leftKind: rem ? 'remove' : 'empty',
          rightNum: add ? add.newLine : null,
          rightText: add ? add.newText : '',
          rightKind: add ? 'add' : 'empty',
        });
      }
    }

    return rows;
  }

  function stripSimpleComments(text, lang) {
    return splitLines(text)
      .filter((line) => {
        const trimmed = line.trim();
        if (lang === 'cpp') return !trimmed.startsWith('//');
        return !trimmed.startsWith('#');
      })
      .join('\n');
  }

  function buildUnifiedDiffPreview(files, stripComments) {
    const chunks = [];
    const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
    for (const file of sorted) {
      const oldText = stripComments
        ? stripSimpleComments(file.originalContent, file.language)
        : file.originalContent;
      const newText = stripComments
        ? stripSimpleComments(file.content, file.language)
        : file.content;
      if (oldText === newText) continue;

      const ops = computeLineOps(oldText, newText);
      const lines = [`--- a/${file.path}`, `+++ b/${file.path}`, '@@ -1 +1 @@'];
      for (const op of ops) {
        if (op.type === 'equal') lines.push(` ${op.oldText}`);
        else if (op.type === 'remove') lines.push(`-${op.oldText}`);
        else lines.push(`+${op.newText}`);
      }
      chunks.push(lines.join('\n'));
    }
    return chunks.join('\n\n');
  }

  function computeWorkspaceDiffStats(files) {
    let modifiedFiles = 0;
    let linesAdded = 0;
    let linesRemoved = 0;

    for (const file of files) {
      if (file.originalContent === file.content) continue;
      modifiedFiles++;
      const ops = computeLineOps(file.originalContent, file.content);
      for (const op of ops) {
        if (op.type === 'add') linesAdded++;
        else if (op.type === 'remove') linesRemoved++;
      }
    }

    const patchText = buildUnifiedDiffPreview(files, false);
    const patchBytes = patchText ? new TextEncoder().encode(patchText).byteLength : 0;

    return { modifiedFiles, linesAdded, linesRemoved, patchBytes, patchText };
  }

  function buildFileTree(files) {
    const root = { name: '', path: '', kind: 'dir', dirs: new Map(), files: [] };

    for (const file of files) {
      const parts = file.path.split('/').filter(Boolean);
      let curr = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        if (!curr.dirs.has(seg)) {
          curr.dirs.set(seg, {
            name: seg,
            path: curr.path ? `${curr.path}/${seg}` : seg,
            kind: 'dir',
            dirs: new Map(),
            files: [],
          });
        }
        curr = curr.dirs.get(seg);
      }
      curr.files.push({
        name: parts[parts.length - 1],
        path: file.path,
        kind: 'file',
        readOnly: file.readOnly,
        isDirty: file.originalContent !== file.content,
        children: [],
      });
    }

    function finalize(node) {
      const dirChildren = Array.from(node.dirs.values())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(finalize);
      const fileChildren = [...node.files].sort((a, b) => a.name.localeCompare(b.name));
      const children = [...dirChildren, ...fileChildren];
      return {
        name: node.name,
        path: node.path,
        kind: 'dir',
        readOnly: false,
        isDirty: children.some((c) => c.isDirty),
        children,
      };
    }

    return finalize(root).children;
  }

  // Lightweight symbol heuristic for live prototype AST Audit preview.
  function estimateAstAudit(files, language) {
    const modifiedClasses = new Set();
    const modifiedFunctions = new Set();
    const bannedViolations = new Set();
    let complexityDelta = 0;
    let locDelta = 0;

    const branchRe = /\b(if|elif|for|while|except|catch|case)\b|&&|\|\|/g;
    const bannedPatterns = [
      { sym: 'os.system', re: /\bos\.system\s*\(/ },
      { sym: 'subprocess.Popen', re: /\bsubprocess\.Popen\s*\(/ },
      { sym: 'eval', re: /\beval\s*\(/ },
      { sym: 'std::system', re: /\bstd::system\s*\(/ },
    ];

    for (const file of files) {
      const cleanOld = stripSimpleComments(file.originalContent, language);
      const cleanNew = stripSimpleComments(file.content, language);
      if (cleanOld === cleanNew) continue;

      const oldLines = splitLines(cleanOld).filter((l) => l.trim().length > 0);
      const newLines = splitLines(cleanNew).filter((l) => l.trim().length > 0);
      locDelta += newLines.length - oldLines.length;

      const oldBranches = (cleanOld.match(branchRe) || []).length;
      const newBranches = (cleanNew.match(branchRe) || []).length;
      complexityDelta += newBranches - oldBranches;

      for (const bp of bannedPatterns) {
        if (bp.re.test(cleanNew)) bannedViolations.add(bp.sym);
      }

      const clsMatch = cleanNew.match(/^\s*(?:class|struct)\s+([A-Za-z_]\w*)/m);
      const fnMatch =
        cleanNew.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/m) ||
        cleanNew.match(/^\s*(?:bool|int|void|auto)\s+([A-Za-z_][\w:]*)\s*\(/m);
      if (clsMatch) modifiedClasses.add(clsMatch[1]);
      if (fnMatch) {
        const fnName = clsMatch && language === 'python' ? `${clsMatch[1]}.${fnMatch[1]}` : fnMatch[1];
        modifiedFunctions.add(fnName);
      }
    }

    return {
      modifiedClasses: Array.from(modifiedClasses).sort(),
      modifiedFunctions: Array.from(modifiedFunctions).sort(),
      complexityDelta,
      locDelta,
      bannedViolations: Array.from(bannedViolations).sort(),
      sanitizedDiff: buildUnifiedDiffPreview(
        files.map((f) => ({ ...f, language })),
        true
      ),
    };
  }

  global.CodeForgeProto = global.CodeForgeProto || {};
  global.CodeForgeProto.DiffEngine = {
    computeLineOps,
    computeSideBySideRows,
    buildUnifiedDiffPreview,
    computeWorkspaceDiffStats,
    buildFileTree,
    estimateAstAudit,
  };
})(window);
