import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyUnifiedPatchToBuffers,
  computeDiffStats,
  generateUnifiedDiff,
} from '../src/lib/unified-diff';
import { buildFileTree } from '../src/lib/file-tree';

describe('unified-diff', () => {
  it('returns empty string when all files match their baseline content', () => {
    const patch = generateUnifiedDiff([
      { path: 'src/a.py', originalContent: 'x = 1\n', content: 'x = 1\n' },
      { path: 'src/b.py', originalContent: 'y = 2\n', content: 'y = 2\n' },
    ]);
    expect(patch).toBe('');
    expect(
      computeDiffStats([
        { path: 'src/a.py', originalContent: 'x = 1\n', content: 'x = 1\n' },
      ])
    ).toEqual({
      modifiedFileCount: 0,
      linesAdded: 0,
      linesRemoved: 0,
      patchBytes: 0,
    });
  });

  it('produces deterministic sorted multi-file git diffs and handles missing trailing newlines', () => {
    const files = [
      { path: 'src/zeta.py', originalContent: 'a = 1', content: 'a = 2' },
      { path: 'src/alpha.py', originalContent: 'x = 1\ny = 2\n', content: 'x = 1\ny = 3\nz = 4\n' },
    ];

    const patch = generateUnifiedDiff(files);
    const alphaIdx = patch.indexOf('diff --git a/src/alpha.py b/src/alpha.py');
    const zetaIdx = patch.indexOf('diff --git a/src/zeta.py b/src/zeta.py');
    expect(alphaIdx).toBeGreaterThanOrEqual(0);
    expect(zetaIdx).toBeGreaterThan(alphaIdx);
    expect(patch).toContain('\\ No newline at end of file');

    const stats = computeDiffStats(files);
    expect(stats.modifiedFileCount).toBe(2);
    expect(stats.linesAdded).toBe(3); // y=3, z=4, a=2
    expect(stats.linesRemoved).toBe(2); // y=2, a=1
    expect(stats.patchBytes).toBe(Buffer.byteLength(patch, 'utf8'));
  });

  it('produces patches accepted cleanly by real `git apply --check` and `git apply`', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-web-git-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
      const original =
        'from src.db import db_pool\n' +
        'from src.models import Order\n\n' +
        'class OrderService:\n' +
        '    def __init__(self, pool=db_pool):\n' +
        '        self.pool = pool\n\n' +
        '    async def process_order(self, order: Order) -> bool:\n' +
        '        conn = await self.pool.acquire(timeout=0.2)\n' +
        '        if order.amount <= 0:\n' +
        '            return False\n\n' +
        '        await conn.execute("INSERT INTO orders VALUES ($1)", order.order_id)\n' +
        '        conn.close()\n' +
        '        return True\n';
      const edited =
        'from src.db import db_pool\n' +
        'from src.models import Order\n\n' +
        'class OrderService:\n' +
        '    def __init__(self, pool=db_pool):\n' +
        '        self.pool = pool\n\n' +
        '    async def process_order(self, order: Order) -> bool:\n' +
        '        conn = await self.pool.acquire(timeout=0.2)\n' +
        '        try:\n' +
        '            if order.amount <= 0:\n' +
        '                return False\n' +
        '            await conn.execute("INSERT INTO orders VALUES ($1)", order.order_id)\n' +
        '            return True\n' +
        '        finally:\n' +
        '            conn.close()\n';

      await fs.writeFile(path.join(tmpDir, 'src', 'order_service.py'), original);
      execFileSync('git', ['-C', tmpDir, 'init', '-q']);
      execFileSync('git', ['-C', tmpDir, 'config', 'user.name', 'CodeForge']);
      execFileSync('git', ['-C', tmpDir, 'config', 'user.email', 'test@codeforge.local']);
      execFileSync('git', ['-C', tmpDir, 'add', '.']);
      execFileSync('git', ['-C', tmpDir, 'commit', '-q', '-m', 'base']);

      const patch = generateUnifiedDiff([
        { path: 'src/order_service.py', originalContent: original, content: edited },
      ]);

      execFileSync('git', ['-C', tmpDir, 'apply', '--check', '-'], { input: patch });
      execFileSync('git', ['-C', tmpDir, 'apply', '-'], { input: patch });

      const onDisk = await fs.readFile(path.join(tmpDir, 'src', 'order_service.py'), 'utf8');
      expect(onDisk).toBe(edited);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('round-trips baseline + unified patch via applyUnifiedPatchToBuffers and reports corrupt hunks cleanly', () => {
    const baseline = [
      { path: 'src/a.py', content: 'line1\nline2\n' },
      { path: 'src/b.py', content: 'unchanged\n' },
      { path: 'src/c.py', content: 'no_nl' },
    ];
    const edited = [
      { path: 'src/a.py', originalContent: 'line1\nline2\n', content: 'line1\nline2_fixed\n' },
      { path: 'src/b.py', originalContent: 'unchanged\n', content: 'unchanged\n' },
      { path: 'src/c.py', originalContent: 'no_nl', content: 'no_nl_2' },
    ];

    const patch = generateUnifiedDiff(edited);
    const rehydrated = applyUnifiedPatchToBuffers(baseline, patch);
    expect(rehydrated.failedPaths).toEqual([]);
    expect(rehydrated.files['src/a.py']).toBe('line1\nline2_fixed\n');
    expect(rehydrated.files['src/b.py']).toBe('unchanged\n');
    expect(rehydrated.files['src/c.py']).toBe('no_nl_2');

    // Empty patch preserves baseline untouched
    const emptyRes = applyUnifiedPatchToBuffers(baseline, '');
    expect(emptyRes.failedPaths).toEqual([]);
    expect(emptyRes.files['src/a.py']).toBe('line1\nline2\n');

    // Corrupt patch records failedPaths without throwing
    const badPatch =
      'diff --git a/src/a.py b/src/a.py\n' +
      '--- a/src/a.py\n' +
      '+++ b/src/a.py\n' +
      '@@ -50,1 +50,1 @@\n' +
      '-does_not_exist\n' +
      '+replacement\n';
    const badRes = applyUnifiedPatchToBuffers(baseline, badPatch);
    expect(badRes.failedPaths).toEqual(['src/a.py']);
    expect(badRes.files['src/a.py']).toBe('line1\nline2\n');
  });

  it('handles 0-byte file diffs without phantom leading newlines, counts ++/-- lines, and survives malformed patches', () => {
    const emptyBaseline = [{ path: 'src/__init__.py', content: '' }];
    const patch = generateUnifiedDiff([
      { path: 'src/__init__.py', originalContent: '', content: 'x = 1\n' },
    ]);
    expect(patch).toContain('@@ -0,0 +1,1 @@');

    const restored = applyUnifiedPatchToBuffers(emptyBaseline, patch);
    expect(restored.failedPaths).toEqual([]);
    expect(restored.files['src/__init__.py']).toBe('x = 1\n');

    const cppStats = computeDiffStats([
      { path: 'src/main.cpp', originalContent: '--count;\n', content: '++count;\n' },
    ]);
    expect(cppStats.linesAdded).toBe(1);
    expect(cppStats.linesRemoved).toBe(1);

    const malformed = applyUnifiedPatchToBuffers(emptyBaseline, 'not a valid patch\n@@ bad @@\n');
    expect(malformed.failedPaths.length).toBeGreaterThan(0);
    expect(malformed.files['src/__init__.py']).toBe('');
  });
});

describe('buildFileTree', () => {
  it('handles empty list and builds sorted directories-first tree with dirty propagation', () => {
    expect(buildFileTree([])).toEqual([]);

    const tree = buildFileTree([
      { path: 'src/utils/helpers.py', readOnly: false, isDirty: true },
      { path: 'pyproject.toml', readOnly: true, isDirty: false },
      { path: 'src/order_service.py', readOnly: false, isDirty: false },
      { path: 'public_tests/test_flow.py', readOnly: false, isDirty: false },
    ]);

    expect(tree.map((n) => `${n.kind}:${n.name}`)).toEqual([
      'dir:public_tests',
      'dir:src',
      'file:pyproject.toml',
    ]);

    const srcDir = tree[1];
    expect(srcDir.kind).toBe('dir');
    expect(srcDir.isDirty).toBe(true); // propagated from src/utils/helpers.py
    expect(srcDir.children.map((n) => `${n.kind}:${n.name}`)).toEqual([
      'dir:utils',
      'file:order_service.py',
    ]);
    expect(srcDir.children[0].isDirty).toBe(true);
    expect(srcDir.children[1].isDirty).toBe(false);
    expect(tree[2].readOnly).toBe(true);
  });
});
