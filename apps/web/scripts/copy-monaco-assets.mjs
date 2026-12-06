import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

async function copyMonacoAssets() {
  const monacoEntry = require.resolve('monaco-editor');
  const sourceVsDir = path.dirname(monacoEntry);
  const targetVsDir = path.resolve(__dirname, '..', 'public', 'monaco', 'vs');

  await fs.rm(targetVsDir, { recursive: true, force: true });
  await fs.mkdir(path.dirname(targetVsDir), { recursive: true });
  await fs.cp(sourceVsDir, targetVsDir, { recursive: true });
}

copyMonacoAssets().catch((err) => {
  console.error('Failed to copy Monaco assets:', err);
  process.exitCode = 1;
});
