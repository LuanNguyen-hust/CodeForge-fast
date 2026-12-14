'use client';

import loader from '@monaco-editor/loader';
import type * as Monaco from 'monaco-editor';
import { registerCodeForgeMonacoThemes } from './monaco-theme';

let monacoPromise: Promise<typeof Monaco> | null = null;

export function loadCodeForgeMonaco(): Promise<typeof Monaco> {
  if (!monacoPromise) {
    loader.config({
      paths: {
        vs: '/monaco/vs',
      },
    });
    monacoPromise = loader
      .init()
      .then((monaco) => {
        registerCodeForgeMonacoThemes(monaco);
        return monaco;
      })
      .catch((err) => {
        // Clear poisoned promise so transient load failures can recover on retry/navigation.
        monacoPromise = null;
        throw err;
      });
  }
  return monacoPromise;
}
