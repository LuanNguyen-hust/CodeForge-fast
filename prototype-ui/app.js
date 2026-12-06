(function (global) {
  'use strict';

  const { CHALLENGES, SCENARIO_PRESETS, DiffEngine, SyntaxHighlighter } = global.CodeForgeProto;

  const state = {
    view: 'catalog', // 'catalog' | 'workspace'
    theme: 'dark',
    sessionMode: 'B2C_TRAIN', // 'B2C_TRAIN' | 'B2B_OA'
    catalogFilters: {
      search: '',
      language: 'ALL',
      difficulty: 'ALL',
    },

    challenge: null,
    sessionStatus: 'ACTIVE', // 'ACTIVE' | 'SUBMITTED'
    files: {}, // path -> { path, originalContent, content, readOnly }
    fileOrder: [],
    collapsedDirs: new Set(),
    openTabs: [],
    activeFilePath: null,
    renderedEditorPath: null,
    activeLine: 1,
    gutterLineCount: 0,
    editorViewMode: 'code', // 'code' | 'diff'
    diffSelectedPath: null,

    sidebarTab: 'files', // 'files' | 'brief'
    sidebarOpen: true,
    consoleTab: 'output', // 'output' | 'ast' | 'history'
    consoleCollapsed: false,
    coachSlotOpen: false,
    loadingSkeleton: false,

    syncStatus: 'idle', // 'idle' | 'pending' | 'syncing' | 'synced' | 'error'
    syncBytes: 0,
    syncTimer: null,

    executionPhase: 'idle', // 'idle' | 'running' | 'submitting'
    executionError: null,
    lastExecution: null,
    history: [],

    oaSecondsRemaining: 0,
    oaTimerInterval: null,
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getDifficultyPillClass(difficulty) {
    if (difficulty === 'EASY') return 'pill-easy';
    if (difficulty === 'HARD') return 'pill-hard';
    if (difficulty === 'STAFF') return 'pill-staff';
    return 'pill-medium';
  }

  function formatLanguageLabel(lang) {
    if (lang === 'python') return 'Python';
    if (lang === 'cpp') return 'C++20';
    return lang;
  }

  function formatFileLanguage(path) {
    if (!path) return 'Plain Text';
    if (path.endsWith('.py')) return 'Python';
    if (path.endsWith('.cpp') || path.endsWith('.hpp') || path.endsWith('.h')) return 'C++20';
    if (path.endsWith('.toml')) return 'TOML';
    if (path.endsWith('.txt')) return 'CMake';
    return 'Plain Text';
  }

  function formatMemoryKb(kb) {
    if (!kb || kb <= 0) return '—';
    return `${(kb / 1024).toFixed(1)} MB`;
  }

  function formatCpuUs(us) {
    if (!us || us <= 0) return '—';
    if (us >= 1_000_000) return `${(us / 1_000_000).toFixed(2)} s`;
    return `${(us / 1000).toFixed(0)} ms`;
  }

  function formatTimer(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function getFileList() {
    return state.fileOrder.map((p) => state.files[p]);
  }

  function canEditCurrentFile() {
    if (!state.activeFilePath || state.sessionStatus !== 'ACTIVE') return false;
    const f = state.files[state.activeFilePath];
    return Boolean(f && !f.readOnly);
  }

  // =========================================================================
  // Theme & OA Timer
  // =========================================================================

  function toggleTheme() {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    const glyph = state.theme === 'dark' ? '☀' : '☾';
    document.querySelectorAll('.theme-icon').forEach((el) => {
      el.textContent = glyph;
    });
  }

  function stopOaTimer() {
    if (state.oaTimerInterval) {
      clearInterval(state.oaTimerInterval);
      state.oaTimerInterval = null;
    }
  }

  function startOaTimer(minutes) {
    stopOaTimer();
    state.oaSecondsRemaining = minutes * 60;
    $('ws-oa-timer-text').textContent = formatTimer(state.oaSecondsRemaining);
    state.oaTimerInterval = setInterval(() => {
      if (state.sessionStatus !== 'ACTIVE') {
        stopOaTimer();
        return;
      }
      state.oaSecondsRemaining = Math.max(0, state.oaSecondsRemaining - 1);
      $('ws-oa-timer-text').textContent = formatTimer(state.oaSecondsRemaining);
    }, 1000);
  }

  // =========================================================================
  // View 1: Catalog Rendering
  // =========================================================================

  function renderCatalog() {
    const q = state.catalogFilters.search.trim().toLowerCase();
    const lang = state.catalogFilters.language;
    const diff = state.catalogFilters.difficulty;

    const filtered = CHALLENGES.filter((ch) => {
      if (lang !== 'ALL' && ch.language !== lang) return false;
      if (diff !== 'ALL' && ch.difficulty !== diff) return false;
      if (q) {
        const hay = `${ch.title} ${ch.slug} ${ch.symptomPreview}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const grid = $('catalog-grid');
    const empty = $('catalog-empty');

    if (filtered.length === 0) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }

    empty.classList.add('hidden');
    grid.innerHTML = filtered
      .map((ch) => {
        const diffClass = getDifficultyPillClass(ch.difficulty);
        return `
          <article class="challenge-card">
            <div>
              <div class="card-meta">
                <div class="card-pills">
                  <span class="pill ${diffClass}">${escapeHtml(ch.difficulty)}</span>
                  <span class="pill pill-neutral">${escapeHtml(formatLanguageLabel(ch.language))}</span>
                </div>
                <span class="mono-subtle">~${ch.estimatedMinutes} min</span>
              </div>
              <h2 class="card-title">${escapeHtml(ch.title)}</h2>
              <div class="card-slug">${escapeHtml(ch.slug)} · ${ch.files.length} files</div>
              <p class="card-desc">${escapeHtml(ch.symptomPreview)}</p>
            </div>
            <div class="card-footer">
              <span class="mono-subtle">${state.sessionMode === 'B2B_OA' ? 'Timed OA Mode' : 'Training Mode'}</span>
              <button type="button" class="btn btn-primary" data-open-challenge="${escapeHtml(ch.slug)}">
                Open Workspace →
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  // =========================================================================
  // Workspace Hydration & Sync Simulation
  // =========================================================================

  function openChallenge(slug) {
    const ch = CHALLENGES.find((c) => c.slug === slug) || CHALLENGES[0];
    if (state.syncTimer) {
      clearTimeout(state.syncTimer);
      state.syncTimer = null;
    }
    stopOaTimer();

    state.view = 'workspace';
    state.challenge = ch;
    state.sessionStatus = 'ACTIVE';
    state.files = {};
    state.fileOrder = [];
    state.collapsedDirs = new Set();

    for (const f of ch.files) {
      state.files[f.path] = {
        path: f.path,
        originalContent: f.content,
        content: f.content,
        readOnly: f.readOnly,
      };
      state.fileOrder.push(f.path);
    }

    const firstSrc =
      state.fileOrder.find(
        (p) => p.startsWith('src/') && !state.files[p].readOnly && !p.endsWith('/__init__.py')
      ) ||
      state.fileOrder.find((p) => !state.files[p].readOnly) ||
      state.fileOrder[0];

    state.openTabs = firstSrc ? [firstSrc] : [];
    state.activeFilePath = firstSrc || null;
    state.renderedEditorPath = null;
    state.activeLine = 1;
    state.gutterLineCount = 0;
    state.diffSelectedPath = firstSrc || null;
    state.editorViewMode = 'code';
    state.syncStatus = 'idle';
    state.syncBytes = 0;
    state.executionPhase = 'idle';
    state.executionError = null;
    state.lastExecution = null;
    state.history = [];
    state.consoleTab = 'output';
    state.consoleCollapsed = false;
    state.loadingSkeleton = false;

    if (state.sessionMode === 'B2B_OA') {
      $('ws-oa-timer').classList.remove('hidden');
      startOaTimer(ch.estimatedMinutes);
    } else {
      $('ws-oa-timer').classList.add('hidden');
    }

    $('catalog-view').classList.add('hidden');
    $('workspace-view').classList.remove('hidden');

    renderBrief();
    renderWorkspaceAll();
  }

  function scheduleMockPatchSync() {
    if (state.syncTimer) clearTimeout(state.syncTimer);
    const stats = DiffEngine.computeWorkspaceDiffStats(getFileList());
    state.syncStatus = 'pending';
    state.syncBytes = stats.patchBytes;
    renderSyncPill();

    state.syncTimer = setTimeout(() => {
      state.syncStatus = 'syncing';
      renderSyncPill();
      state.syncTimer = setTimeout(() => {
        const latest = DiffEngine.computeWorkspaceDiffStats(getFileList());
        state.syncStatus = latest.modifiedFiles > 0 ? 'synced' : 'idle';
        state.syncBytes = latest.patchBytes;
        renderSyncPill();
      }, 180);
    }, 350);
  }

  // =========================================================================
  // Workspace Rendering
  // =========================================================================

  function renderWorkspaceAll() {
    renderHeader();
    renderSyncPill();
    renderFileTree();
    renderEditorTabs();
    renderEditorPane();
    renderConsole();
  }

  function renderHeader() {
    const ch = state.challenge;
    if (!ch) return;

    $('ws-challenge-slug').textContent = ch.slug;
    const diffPill = $('ws-difficulty-pill');
    diffPill.textContent = ch.difficulty;
    diffPill.className = `pill ${getDifficultyPillClass(ch.difficulty)}`;
    $('ws-language-pill').textContent = formatLanguageLabel(ch.language);

    const sessionBadge = $('ws-session-badge');
    if (state.sessionStatus === 'SUBMITTED') {
      sessionBadge.textContent = 'SUBMITTED';
      sessionBadge.className = 'pill pill-neutral';
    } else {
      sessionBadge.className = 'pill pill-neutral hidden';
    }

    const stats = DiffEngine.computeWorkspaceDiffStats(getFileList());
    const diffBadge = $('ws-diff-count-badge');
    if (stats.modifiedFiles > 0) {
      diffBadge.textContent = String(stats.modifiedFiles);
      diffBadge.classList.remove('hidden');
    } else {
      diffBadge.classList.add('hidden');
    }

    $('btn-view-code').classList.toggle('active', state.editorViewMode === 'code');
    $('btn-view-diff').classList.toggle('active', state.editorViewMode === 'diff');

    const isBusy = state.executionPhase !== 'idle';
    const isLocked = state.sessionStatus !== 'ACTIVE';
    const runBtn = $('btn-run-tests');
    const subBtn = $('btn-submit-solution');

    runBtn.disabled = isBusy || isLocked;
    subBtn.disabled = isBusy || isLocked;

    runBtn.querySelector('.btn-spinner').classList.toggle('hidden', state.executionPhase !== 'running');
    runBtn.querySelector('.btn-label').textContent =
      state.executionPhase === 'running' ? 'Running…' : '▶ Run Tests';

    subBtn.querySelector('.btn-spinner').classList.toggle('hidden', state.executionPhase !== 'submitting');
    subBtn.querySelector('.btn-label').textContent =
      state.executionPhase === 'submitting' ? 'Submitting…' : 'Submit';

    // Submitted banner
    const banner = $('ws-submitted-banner');
    if (state.sessionStatus === 'SUBMITTED' && state.lastExecution) {
      const passed = state.lastExecution.status === 'PASSED';
      banner.classList.remove('hidden');
      banner.classList.toggle('verdict-fail', !passed);
      $('ws-submitted-title').textContent = passed
        ? 'Submission Passed All Deterministic Gates'
        : `Submission Recorded — ${state.lastExecution.status}`;
      $('ws-submitted-meta').textContent =
        `${state.lastExecution.passedCount} passed · ${state.lastExecution.failedCount} failed · RAM ${formatMemoryKb(state.lastExecution.peakMemoryKb)} · CPU ${formatCpuUs(state.lastExecution.cpuTimeUs)}`;
    } else {
      banner.classList.add('hidden');
    }

    $('ws-loading-skeleton').classList.toggle('hidden', !state.loadingSkeleton);
  }

  function renderSyncPill() {
    const pill = $('ws-sync-pill');
    const text = $('ws-sync-text');
    pill.className = `sync-pill sync-${state.syncStatus}`;

    if (state.syncStatus === 'idle') text.textContent = 'Synced · Baseline';
    else if (state.syncStatus === 'pending') text.textContent = 'Unsaved edits…';
    else if (state.syncStatus === 'syncing') text.textContent = 'Syncing patch…';
    else if (state.syncStatus === 'synced') text.textContent = `Synced · ${state.syncBytes} B`;
    else text.textContent = 'Sync failed — retry on Run';
  }

  function renderBrief() {
    const ch = state.challenge;
    if (!ch) return;
    $('brief-title').textContent = ch.title;
    $('brief-summary').textContent = ch.brief.summary;
    $('brief-symptoms').innerHTML = ch.brief.observedSymptoms
      .map((s) => `<li>${escapeHtml(s)}</li>`)
      .join('');
    $('brief-constraints').innerHTML = ch.brief.constraints
      .map((c) => `<li>${escapeHtml(c)}</li>`)
      .join('');
    $('brief-protected').innerHTML = ch.brief.protectedFiles
      .map((p) => `<span class="code-chip">🔒 ${escapeHtml(p)}</span>`)
      .join('');
  }

  function renderFileTree() {
    const files = getFileList();
    const tree = DiffEngine.buildFileTree(files);
    const stats = DiffEngine.computeWorkspaceDiffStats(files);

    const dirtyBadge = $('sidebar-dirty-badge');
    if (stats.modifiedFiles > 0) {
      dirtyBadge.textContent = String(stats.modifiedFiles);
      dirtyBadge.classList.remove('hidden');
    } else {
      dirtyBadge.classList.add('hidden');
    }

    function renderGuides(depth, ancestorContinues, isLast) {
      if (depth === 0) return '';
      const cols = ancestorContinues.map(
        (continues) => `<span class="tree-guide ${continues ? '' : 'guide-empty'}" aria-hidden="true"></span>`
      );
      cols.push(
        `<span class="tree-guide guide-branch ${isLast ? 'guide-last' : ''}" aria-hidden="true"></span>`
      );
      return `<span class="tree-guides" aria-hidden="true">${cols.join('')}</span>`;
    }

    const lines = [];
    function walk(nodes, depth, ancestorContinues) {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const isLast = i === nodes.length - 1;

        if (depth === 0 && i > 0 && (nodes[i - 1].kind === 'dir' || node.kind === 'dir')) {
          lines.push('<div class="tree-root-break" role="separator"></div>');
        }

        const guidesHtml = renderGuides(depth, ancestorContinues, isLast);

        if (node.kind === 'dir') {
          const collapsed = state.collapsedDirs.has(node.path);
          lines.push(`
            <button
              type="button"
              class="tree-row tree-dir"
              role="treeitem"
              aria-expanded="${!collapsed}"
              data-depth="${depth}"
              data-dir-toggle="${escapeHtml(node.path)}"
            >
              <span class="tree-row-left">
                ${guidesHtml}
                <span class="tree-item-content">
                  <span class="tree-caret">${collapsed ? '▸' : '▾'}</span>
                  <span class="tree-name">${escapeHtml(node.name)}/</span>
                </span>
              </span>
              <span class="tree-badges">
                ${node.isDirty ? '<span class="dirty-dot" title="Contains unsaved changes"></span>' : ''}
              </span>
            </button>
          `);
          if (!collapsed) {
            const nextAncestors = depth === 0 ? [] : [...ancestorContinues, !isLast];
            walk(node.children, depth + 1, nextAncestors);
          }
        } else {
          const isActive = node.path === state.activeFilePath;
          const rootSpacer =
            depth === 0 ? '<span class="tree-file-spacer" aria-hidden="true"></span>' : '';
          lines.push(`
            <button
              type="button"
              class="tree-row ${isActive ? 'active' : ''}"
              role="treeitem"
              aria-selected="${isActive}"
              data-depth="${depth}"
              data-open-file="${escapeHtml(node.path)}"
            >
              <span class="tree-row-left">
                ${guidesHtml}
                <span class="tree-item-content">
                  ${rootSpacer}
                  <span class="tree-name">${escapeHtml(node.name)}</span>
                </span>
              </span>
              <span class="tree-badges">
                ${node.readOnly ? '<span class="lock-mini" title="Read-only file">🔒</span>' : ''}
                ${node.isDirty ? '<span class="dirty-dot" title="Modified"></span>' : ''}
              </span>
            </button>
          `);
        }
      }
    }
    walk(tree, 0, []);
    $('file-tree-container').innerHTML = lines.join('');

    $('sidebar-diff-stat').innerHTML =
      stats.modifiedFiles > 0
        ? `<span class="stat-add">+${stats.linesAdded}</span> <span class="stat-del">-${stats.linesRemoved}</span> · ${stats.modifiedFiles} file${stats.modifiedFiles > 1 ? 's' : ''}`
        : 'No local changes';

    const activeFile = state.activeFilePath ? state.files[state.activeFilePath] : null;
    const activeDirty = Boolean(activeFile && activeFile.content !== activeFile.originalContent);
    const locked = state.sessionStatus !== 'ACTIVE';
    $('btn-revert-file').disabled = locked || !activeDirty;
    $('btn-revert-all').disabled = locked || stats.modifiedFiles === 0;
  }

  function renderEditorTabs() {
    const container = $('editor-tabs');
    container.innerHTML = state.openTabs
      .map((path) => {
        const f = state.files[path];
        if (!f) return '';
        const name = path.split('/').pop();
        const isDirty = f.content !== f.originalContent;
        const isActive = path === state.activeFilePath;
        return `
          <div class="editor-tab ${isActive ? 'active' : ''}" role="tab" aria-selected="${isActive}" data-select-tab="${escapeHtml(path)}">
            ${f.readOnly ? '<span class="lock-mini" title="Read-only">🔒</span>' : ''}
            <span>${escapeHtml(name)}</span>
            ${isDirty ? '<span class="dirty-dot"></span>' : ''}
            <button type="button" class="tab-close" data-close-tab="${escapeHtml(path)}" aria-label="Close ${escapeHtml(name)}">×</button>
          </div>
        `;
      })
      .join('');

    $('editor-breadcrumb').textContent = state.activeFilePath
      ? state.activeFilePath.split('/').join(' / ')
      : 'No file open';
  }

  function highlightActiveGutterLine(lineNum) {
    const gutter = $('editor-gutter');
    if (!gutter) return;
    const prev = gutter.querySelector('.gutter-line.active');
    if (prev && Number(prev.getAttribute('data-line')) === lineNum) return;
    if (prev) prev.classList.remove('active');
    const next = gutter.children[lineNum - 1];
    if (next) next.classList.add('active');
  }

  function updateGutter(content) {
    const gutter = $('editor-gutter');
    const lineCount = Math.max(1, (content || '').split('\n').length);
    state.activeLine = Math.min(Math.max(1, state.activeLine), lineCount);

    if (lineCount !== state.gutterLineCount || gutter.childElementCount !== lineCount) {
      const parts = [];
      for (let i = 1; i <= lineCount; i++) {
        const cls = i === state.activeLine ? 'gutter-line active' : 'gutter-line';
        parts.push(`<div class="${cls}" data-line="${i}">${i}</div>`);
      }
      gutter.innerHTML = parts.join('');
      state.gutterLineCount = lineCount;
    } else {
      highlightActiveGutterLine(state.activeLine);
    }
  }

  function updateCodeHighlight(content, filePath) {
    const codeEl = $('code-highlight-code');
    if (!codeEl) return;
    const text = content || '';
    const html = SyntaxHighlighter.highlight(text, filePath);
    // Append a trailing space on trailing newlines so <pre> height matches <textarea> exactly.
    codeEl.innerHTML = text.endsWith('\n') ? `${html} ` : html || ' ';
  }

  function syncEditorScroll() {
    const ta = $('code-textarea');
    $('editor-gutter').scrollTop = ta.scrollTop;
    const hl = $('code-highlight');
    hl.scrollTop = ta.scrollTop;
    hl.scrollLeft = ta.scrollLeft;
  }

  function updateCursorStatus() {
    const ta = $('code-textarea');
    const pos = ta.selectionStart || 0;
    const before = ta.value.slice(0, pos);
    const lines = before.split('\n');
    const ln = lines.length;
    const col = lines[lines.length - 1].length + 1;
    state.activeLine = ln;
    $('status-cursor').textContent = `Ln ${ln}, Col ${col}`;
    highlightActiveGutterLine(ln);
  }

  function renderEditorPane() {
    const active = state.activeFilePath ? state.files[state.activeFilePath] : null;
    const roBanner = $('editor-readonly-banner');

    if (state.sessionStatus !== 'ACTIVE') {
      roBanner.classList.remove('hidden');
      $('editor-readonly-text').textContent =
        'Session submitted — workspace is locked in read-only review mode.';
    } else if (active && active.readOnly) {
      roBanner.classList.remove('hidden');
      $('editor-readonly-text').textContent =
        `${active.path} is protected by challenge policy (banned_paths) and cannot be edited.`;
    } else {
      roBanner.classList.add('hidden');
    }

    $('status-lang').textContent = formatFileLanguage(state.activeFilePath);

    const codePane = $('editor-code-pane');
    const diffPane = $('editor-diff-pane');

    if (state.editorViewMode === 'code') {
      codePane.classList.remove('hidden');
      diffPane.classList.add('hidden');

      const ta = $('code-textarea');
      if (active) {
        const switchedFile = state.renderedEditorPath !== active.path;
        if (ta.value !== active.content) {
          ta.value = active.content;
        }
        if (switchedFile) {
          state.renderedEditorPath = active.path;
          state.activeLine = 1;
          ta.setSelectionRange(0, 0);
          ta.scrollTop = 0;
          ta.scrollLeft = 0;
        }
        const editable = canEditCurrentFile();
        ta.readOnly = !editable;
        codePane.classList.toggle('is-readonly', !editable);
        updateGutter(active.content);
        updateCodeHighlight(active.content, active.path);
        syncEditorScroll();
        updateCursorStatus();
      } else {
        state.renderedEditorPath = null;
        state.activeLine = 1;
        ta.value = '';
        ta.readOnly = true;
        codePane.classList.add('is-readonly');
        updateGutter('');
        updateCodeHighlight('', null);
      }
    } else {
      codePane.classList.add('hidden');
      diffPane.classList.remove('hidden');
      renderDiffPane();
    }
  }

  function renderDiffPane() {
    const files = getFileList();
    const select = $('diff-file-select');
    const dirtyFiles = files.filter((f) => f.content !== f.originalContent);

    if (!state.diffSelectedPath || !state.files[state.diffSelectedPath]) {
      state.diffSelectedPath =
        (dirtyFiles[0] && dirtyFiles[0].path) || state.activeFilePath || state.fileOrder[0];
    }

    select.innerHTML = files
      .map((f) => {
        const mark = f.content !== f.originalContent ? ' ●' : '';
        const selected = f.path === state.diffSelectedPath ? 'selected' : '';
        return `<option value="${escapeHtml(f.path)}" ${selected}>${escapeHtml(f.path)}${mark}</option>`;
      })
      .join('');

    const target = state.files[state.diffSelectedPath];
    const emptyEl = $('diff-empty');
    const tableWrap = $('diff-table-wrap');

    if (!target || target.content === target.originalContent) {
      emptyEl.classList.remove('hidden');
      tableWrap.classList.add('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    tableWrap.classList.remove('hidden');

    const rows = DiffEngine.computeSideBySideRows(target.originalContent, target.content);
    $('diff-tbody').innerHTML = rows
      .map(
        (r) => `
          <tr>
            <td class="cell-num kind-${r.leftKind}">${r.leftNum ?? ''}</td>
            <td class="cell-left kind-${r.leftKind}">${SyntaxHighlighter.highlight(r.leftText, target.path)}</td>
            <td class="cell-num kind-${r.rightKind}">${r.rightNum ?? ''}</td>
            <td class="kind-${r.rightKind}">${SyntaxHighlighter.highlight(r.rightText, target.path)}</td>
          </tr>
        `
      )
      .join('');
  }

  function renderConsole() {
    const exec = state.lastExecution;
    const statusPill = $('console-status-pill');
    const countsEl = $('console-counts');
    const telemetryWrap = $('console-telemetry');
    const errAlert = $('console-error-alert');

    if (state.executionError) {
      errAlert.classList.remove('hidden');
      $('console-error-title').textContent = state.executionError.title;
      $('console-error-msg').textContent = state.executionError.message;
    } else {
      errAlert.classList.add('hidden');
    }

    if (!exec) {
      statusPill.textContent = 'READY';
      statusPill.className = 'pill pill-neutral';
      countsEl.textContent = 'Run tests to inspect output and telemetry';
      telemetryWrap.classList.add('hidden');
      $('console-stdout').textContent =
        'Ready. Click "Run Tests" (Ctrl/Cmd + Enter) to execute public tests inside an isolated --network none sandbox.';
      $('console-stderr').classList.add('hidden');
    } else {
      statusPill.textContent = exec.status;
      statusPill.className = `pill ${
        exec.status === 'PASSED'
          ? 'pill-pass'
          : exec.status === 'TIME_LIMIT_EXCEEDED'
            ? 'pill-warn'
            : 'pill-fail'
      }`;
      countsEl.textContent = `${exec.passedCount} passed · ${exec.failedCount} failed · exit ${exec.exitCode}`;

      telemetryWrap.classList.remove('hidden');
      $('metric-ram').textContent = formatMemoryKb(exec.peakMemoryKb);
      $('metric-cpu').textContent = formatCpuUs(exec.cpuTimeUs);
      $('metric-truncated').classList.toggle('hidden', !exec.outputTruncated);

      $('console-stdout').textContent = exec.stdout || '(no stdout emitted)';
      const stderrEl = $('console-stderr');
      if (exec.stderr) {
        stderrEl.textContent = exec.stderr;
        stderrEl.classList.remove('hidden');
      } else {
        stderrEl.classList.add('hidden');
      }
    }

    // AST Audit Panel (either from last execution override or live estimate)
    const ast =
      (exec && exec.astSummary) ||
      (state.challenge ? DiffEngine.estimateAstAudit(getFileList(), state.challenge.language) : null);

    if (ast) {
      const hasViolations = ast.bannedViolations.length > 0;
      $('ast-violation-dot').classList.toggle('hidden', !hasViolations);
      $('ast-banned-alert').classList.toggle('hidden', !hasViolations);
      $('ast-banned-list').textContent = hasViolations
        ? `Violated symbols: ${ast.bannedViolations.join(', ')}`
        : '';

      $('ast-functions').innerHTML =
        ast.modifiedFunctions.length > 0
          ? ast.modifiedFunctions.map((fn) => `<span class="code-chip">${escapeHtml(fn)}</span>`).join('')
          : '<span class="muted">None</span>';
      $('ast-classes').innerHTML =
        ast.modifiedClasses.length > 0
          ? ast.modifiedClasses.map((cls) => `<span class="code-chip">${escapeHtml(cls)}</span>`).join('')
          : '<span class="muted">None</span>';
      $('ast-complexity').textContent =
        ast.complexityDelta > 0 ? `+${ast.complexityDelta}` : String(ast.complexityDelta);
      $('ast-loc').textContent = ast.locDelta > 0 ? `+${ast.locDelta}` : String(ast.locDelta);
      $('ast-sanitized-diff').innerHTML = ast.sanitizedDiff
        ? SyntaxHighlighter.highlightDiff(ast.sanitizedDiff)
        : '<span class="muted">No structural diff yet.</span>';
    }

    // History Tab
    $('history-count-badge').textContent = String(state.history.length);
    const histEl = $('history-list');
    if (state.history.length === 0) {
      histEl.innerHTML = '<p class="muted">No runs recorded in this session yet.</p>';
    } else {
      histEl.innerHTML = state.history
        .map((entry, idx) => {
          const pillCls =
            entry.response.status === 'PASSED'
              ? 'pill-pass'
              : entry.response.status === 'TIME_LIMIT_EXCEEDED'
                ? 'pill-warn'
                : 'pill-fail';
          return `
            <button type="button" class="history-item" data-history-idx="${idx}">
              <span class="history-item-left">
                <span class="pill ${pillCls}">${escapeHtml(entry.response.status)}</span>
                <strong>${entry.mode === 'HIDDEN_SUBMIT' ? 'Submit (Public + Hidden)' : 'Public Run'}</strong>
                <span class="mono-subtle">${entry.response.passedCount} passed · ${entry.response.failedCount} failed</span>
              </span>
              <span class="mono-subtle">${escapeHtml(entry.time)} · ${formatMemoryKb(entry.response.peakMemoryKb)}</span>
            </button>
          `;
        })
        .join('');
    }
  }

  // =========================================================================
  // Simulated Execution Actions (Run / Submit / Scenarios)
  // =========================================================================

  function evaluateCurrentCode(mode) {
    const files = getFileList();
    const ast = DiffEngine.estimateAstAudit(files, state.challenge.language);

    if (ast.bannedViolations.length > 0) {
      return {
        ...SCENARIO_PRESETS.astViolation,
        stderr: `Banned symbol usage detected by tree-sitter AST audit before execution: ${ast.bannedViolations.join(', ')}`,
        astSummary: ast,
      };
    }

    if (mode === 'PUBLIC_RUN') {
      return {
        ...SCENARIO_PRESETS.publicPass,
        astSummary: ast,
      };
    }

    // Check if user applied a realistic fix for py-order-leak (or canonical fix for other challenges)
    const isFixed = Object.entries(state.challenge.canonicalFixes || {}).some(([p, canonical]) => {
      const f = state.files[p];
      if (!f) return false;
      if (f.content.trim() === canonical.trim()) return true;
      if (state.challenge.slug === 'py-order-leak') {
        return f.content.includes('finally:') && f.content.includes('conn.close()');
      }
      if (state.challenge.slug === 'cpp-lock-order-deadlock') {
        return f.content.includes('scoped_lock');
      }
      if (state.challenge.slug === 'py-cache-ttl-expiry') {
        return f.content.includes('>= expires_at');
      }
      return f.content !== f.originalContent;
    });

    const base = isFixed ? SCENARIO_PRESETS.submitPassFix : SCENARIO_PRESETS.hiddenFailLeak;
    return {
      ...base,
      astSummary: ast,
    };
  }

  function recordExecution(mode, response) {
    state.lastExecution = response;
    state.history.unshift({
      mode,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      response,
    });
    if (response.status === 'AST_VIOLATION') {
      setConsoleTab('ast');
    } else {
      setConsoleTab('output');
    }
    state.consoleCollapsed = false;
    $('ws-console').classList.remove('collapsed');
  }

  function runPublicTests() {
    if (state.executionPhase !== 'idle' || state.sessionStatus !== 'ACTIVE') return;
    state.executionPhase = 'running';
    state.executionError = null;
    renderHeader();

    setTimeout(() => {
      const resp = evaluateCurrentCode('PUBLIC_RUN');
      state.executionPhase = 'idle';
      recordExecution('PUBLIC_RUN', resp);
      renderWorkspaceAll();
    }, 360);
  }

  function openSubmitModal() {
    if (state.executionPhase !== 'idle' || state.sessionStatus !== 'ACTIVE') return;
    const files = getFileList();
    const stats = DiffEngine.computeWorkspaceDiffStats(files);
    const dirty = files.filter((f) => f.content !== f.originalContent);

    $('modal-diff-summary').innerHTML =
      stats.modifiedFiles > 0
        ? `<span class="stat-add">+${stats.linesAdded}</span> <span class="stat-del">-${stats.linesRemoved}</span> across ${stats.modifiedFiles} file${stats.modifiedFiles > 1 ? 's' : ''} (${stats.patchBytes} B)`
        : 'Baseline (0 modified files)';

    $('modal-modified-files').innerHTML =
      dirty.length > 0
        ? dirty.map((f) => `<span class="code-chip">${escapeHtml(f.path)}</span>`).join('')
        : '<span class="muted">No files edited yet — hidden tests will run on baseline code.</span>';

    $('submit-modal-backdrop').classList.remove('hidden');
  }

  function closeSubmitModal() {
    $('submit-modal-backdrop').classList.add('hidden');
  }

  function confirmSubmitSolution() {
    closeSubmitModal();
    if (state.executionPhase !== 'idle' || state.sessionStatus !== 'ACTIVE') return;
    state.executionPhase = 'submitting';
    state.executionError = null;
    renderHeader();

    setTimeout(() => {
      const resp = evaluateCurrentCode('HIDDEN_SUBMIT');
      state.executionPhase = 'idle';
      state.sessionStatus = 'SUBMITTED';
      stopOaTimer();
      recordExecution('HIDDEN_SUBMIT', resp);
      renderWorkspaceAll();
    }, 480);
  }

  // =========================================================================
  // Tab & Panel Switching
  // =========================================================================

  function setSidebarTab(tab) {
    state.sidebarTab = tab;
    document.querySelectorAll('[data-sidebar-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-sidebar-tab') === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('sidebar-panel-files').classList.toggle('hidden', tab !== 'files');
    $('sidebar-panel-brief').classList.toggle('hidden', tab !== 'brief');
  }

  function setConsoleTab(tab) {
    state.consoleTab = tab;
    document.querySelectorAll('[data-console-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-console-tab') === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('console-panel-output').classList.toggle('hidden', tab !== 'output');
    $('console-panel-ast').classList.toggle('hidden', tab !== 'ast');
    $('console-panel-history').classList.toggle('hidden', tab !== 'history');
  }

  function triggerScenario(scenario) {
    if (state.view !== 'workspace') {
      openChallenge('py-order-leak');
    }

    if (scenario === 'reset') {
      openChallenge(state.challenge.slug);
      return;
    }

    if (scenario === 'loading') {
      state.loadingSkeleton = !state.loadingSkeleton;
      renderHeader();
      return;
    }

    state.loadingSkeleton = false;

    if (scenario === 'apply-fix') {
      state.sessionStatus = 'ACTIVE';
      for (const [path, fixed] of Object.entries(state.challenge.canonicalFixes || {})) {
        if (state.files[path]) {
          state.files[path].content = fixed;
          state.activeFilePath = path;
          state.diffSelectedPath = path;
          if (!state.openTabs.includes(path)) state.openTabs.push(path);
        }
      }
      state.syncStatus = 'synced';
      state.syncBytes = DiffEngine.computeWorkspaceDiffStats(getFileList()).patchBytes;
      state.executionError = null;
      renderWorkspaceAll();
      return;
    }

    if (scenario === 'sync-error') {
      state.syncStatus = 'error';
      renderSyncPill();
      return;
    }

    if (scenario === 'rate-limit') {
      state.executionError = {
        title: '429 Too Many Requests',
        message: 'Execution rate limit reached. Retry in 15 seconds.',
      };
      setConsoleTab('output');
      state.consoleCollapsed = false;
      $('ws-console').classList.remove('collapsed');
      renderConsole();
      return;
    }

    if (scenario === 'pool-busy') {
      state.executionError = {
        title: '503 Service Unavailable',
        message: 'All warm sandbox containers are currently busy. Your patch is safely saved in Redis.',
      };
      setConsoleTab('output');
      state.consoleCollapsed = false;
      $('ws-console').classList.remove('collapsed');
      renderConsole();
      return;
    }

    state.executionError = null;
    if (scenario === 'public-pass') {
      recordExecution('PUBLIC_RUN', {
        ...SCENARIO_PRESETS.publicPass,
        astSummary: DiffEngine.estimateAstAudit(getFileList(), state.challenge.language),
      });
    } else if (scenario === 'hidden-fail') {
      recordExecution('HIDDEN_SUBMIT', {
        ...SCENARIO_PRESETS.hiddenFailLeak,
        astSummary: DiffEngine.estimateAstAudit(getFileList(), state.challenge.language),
      });
    } else if (scenario === 'ast-violation') {
      recordExecution('PUBLIC_RUN', {
        ...SCENARIO_PRESETS.astViolation,
        astSummary: SCENARIO_PRESETS.astViolation.astOverride,
      });
    } else if (scenario === 'timeout') {
      recordExecution('HIDDEN_SUBMIT', {
        ...SCENARIO_PRESETS.timeout,
        astSummary: DiffEngine.estimateAstAudit(getFileList(), state.challenge.language),
      });
    } else if (scenario === 'oom') {
      recordExecution('HIDDEN_SUBMIT', {
        ...SCENARIO_PRESETS.oom,
        astSummary: DiffEngine.estimateAstAudit(getFileList(), state.challenge.language),
      });
    }
    renderWorkspaceAll();
  }

  // =========================================================================
  // Resizers (Sidebar & Console)
  // =========================================================================

  function bindResizers() {
    const sideHandle = $('sidebar-resizer');
    const sidebar = $('ws-sidebar');
    sideHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      sideHandle.classList.add('dragging');
      const startX = e.clientX;
      const startW = sidebar.getBoundingClientRect().width;
      const onMove = (ev) => {
        const nextW = Math.min(440, Math.max(190, startW + (ev.clientX - startX)));
        sidebar.style.width = `${nextW}px`;
      };
      const onUp = () => {
        sideHandle.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    const conHandle = $('console-resizer');
    const consoleEl = $('ws-console');
    conHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      conHandle.classList.add('dragging');
      const startY = e.clientY;
      const startH = consoleEl.getBoundingClientRect().height;
      const onMove = (ev) => {
        state.consoleCollapsed = false;
        consoleEl.classList.remove('collapsed');
        const nextH = Math.min(window.innerHeight * 0.6, Math.max(110, startH - (ev.clientY - startY)));
        consoleEl.style.height = `${nextH}px`;
      };
      const onUp = () => {
        conHandle.classList.remove('dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  // =========================================================================
  // Event Wiring
  // =========================================================================

  function bindEvents() {
    // Catalog controls
    document.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.sessionMode = btn.getAttribute('data-mode');
        document.querySelectorAll('[data-mode]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderCatalog();
      });
    });

    $('catalog-search').addEventListener('input', (e) => {
      state.catalogFilters.search = e.target.value;
      renderCatalog();
    });
    $('filter-language').addEventListener('change', (e) => {
      state.catalogFilters.language = e.target.value;
      renderCatalog();
    });
    $('filter-difficulty').addEventListener('change', (e) => {
      state.catalogFilters.difficulty = e.target.value;
      renderCatalog();
    });
    $('catalog-reset-filters').addEventListener('click', () => {
      state.catalogFilters = { search: '', language: 'ALL', difficulty: 'ALL' };
      $('catalog-search').value = '';
      $('filter-language').value = 'ALL';
      $('filter-difficulty').value = 'ALL';
      renderCatalog();
    });

    $('catalog-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-challenge]');
      if (btn) openChallenge(btn.getAttribute('data-open-challenge'));
    });

    // Theme toggles
    $('catalog-theme-toggle').addEventListener('click', toggleTheme);
    $('ws-theme-toggle').addEventListener('click', toggleTheme);

    // Workspace header
    $('btn-back-catalog').addEventListener('click', () => {
      stopOaTimer();
      state.view = 'catalog';
      $('workspace-view').classList.add('hidden');
      $('catalog-view').classList.remove('hidden');
      renderCatalog();
    });

    $('btn-toggle-sidebar').addEventListener('click', () => {
      state.sidebarOpen = !state.sidebarOpen;
      $('ws-sidebar').classList.toggle('hidden', !state.sidebarOpen);
      $('sidebar-resizer').classList.toggle('hidden', !state.sidebarOpen);
    });

    $('btn-view-code').addEventListener('click', () => {
      state.editorViewMode = 'code';
      renderHeader();
      renderEditorPane();
    });

    $('btn-view-diff').addEventListener('click', () => {
      state.editorViewMode = 'diff';
      state.diffSelectedPath = state.activeFilePath;
      renderHeader();
      renderEditorPane();
    });

    $('btn-run-tests').addEventListener('click', runPublicTests);
    $('btn-submit-solution').addEventListener('click', openSubmitModal);
    $('btn-start-fresh-session').addEventListener('click', () => {
      if (state.challenge) openChallenge(state.challenge.slug);
    });

    $('btn-toggle-coach-slot').addEventListener('click', () => {
      state.coachSlotOpen = !state.coachSlotOpen;
      $('ws-coach-slot').classList.toggle('hidden', !state.coachSlotOpen);
    });
    $('btn-close-coach-slot').addEventListener('click', () => {
      state.coachSlotOpen = false;
      $('ws-coach-slot').classList.add('hidden');
    });

    // Sidebar tabs & tree
    document.querySelectorAll('[data-sidebar-tab]').forEach((btn) => {
      btn.addEventListener('click', () => setSidebarTab(btn.getAttribute('data-sidebar-tab')));
    });

    $('file-tree-container').addEventListener('click', (e) => {
      const dirBtn = e.target.closest('[data-dir-toggle]');
      if (dirBtn) {
        const p = dirBtn.getAttribute('data-dir-toggle');
        if (state.collapsedDirs.has(p)) state.collapsedDirs.delete(p);
        else state.collapsedDirs.add(p);
        renderFileTree();
        return;
      }
      const fileBtn = e.target.closest('[data-open-file]');
      if (fileBtn) {
        const p = fileBtn.getAttribute('data-open-file');
        state.activeFilePath = p;
        state.diffSelectedPath = p;
        if (!state.openTabs.includes(p)) state.openTabs.push(p);
        renderFileTree();
        renderEditorTabs();
        renderEditorPane();
      }
    });

    $('btn-revert-file').addEventListener('click', () => {
      if (!state.activeFilePath || state.sessionStatus !== 'ACTIVE') return;
      const f = state.files[state.activeFilePath];
      if (!f) return;
      f.content = f.originalContent;
      scheduleMockPatchSync();
      renderWorkspaceAll();
    });

    $('btn-revert-all').addEventListener('click', () => {
      if (state.sessionStatus !== 'ACTIVE') return;
      for (const f of getFileList()) {
        f.content = f.originalContent;
      }
      scheduleMockPatchSync();
      renderWorkspaceAll();
    });

    // Editor tabs
    $('editor-tabs').addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close-tab]');
      if (closeBtn) {
        e.stopPropagation();
        const p = closeBtn.getAttribute('data-close-tab');
        const idx = state.openTabs.indexOf(p);
        state.openTabs = state.openTabs.filter((t) => t !== p);
        if (state.activeFilePath === p) {
          state.activeFilePath = state.openTabs[idx] || state.openTabs[idx - 1] || null;
        }
        renderFileTree();
        renderEditorTabs();
        renderEditorPane();
        return;
      }
      const tab = e.target.closest('[data-select-tab]');
      if (tab) {
        const p = tab.getAttribute('data-select-tab');
        state.activeFilePath = p;
        state.diffSelectedPath = p;
        renderFileTree();
        renderEditorTabs();
        renderEditorPane();
      }
    });

    // Code textarea editing, scroll sync & Tab indent
    const ta = $('code-textarea');
    ta.addEventListener('input', () => {
      if (!canEditCurrentFile()) return;
      const f = state.files[state.activeFilePath];
      f.content = ta.value;
      updateGutter(f.content);
      updateCodeHighlight(f.content, f.path);
      syncEditorScroll();
      updateCursorStatus();
      scheduleMockPatchSync();
      renderHeader();
      renderFileTree();
      renderEditorTabs();
      renderConsole();
    });

    ta.addEventListener('scroll', syncEditorScroll);

    ta.addEventListener('keyup', updateCursorStatus);
    ta.addEventListener('click', updateCursorStatus);
    ta.addEventListener('mouseup', updateCursorStatus);
    ta.addEventListener('focus', updateCursorStatus);

    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && canEditCurrentFile()) {
        e.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = `${ta.value.slice(0, start)}    ${ta.value.slice(end)}`;
        ta.selectionStart = ta.selectionEnd = start + 4;
        ta.dispatchEvent(new Event('input'));
      }
    });

    $('diff-file-select').addEventListener('change', (e) => {
      state.diffSelectedPath = e.target.value;
      renderDiffPane();
    });

    // Console tabs & controls
    document.querySelectorAll('[data-console-tab]').forEach((btn) => {
      btn.addEventListener('click', () => setConsoleTab(btn.getAttribute('data-console-tab')));
    });

    $('btn-toggle-console').addEventListener('click', () => {
      state.consoleCollapsed = !state.consoleCollapsed;
      $('ws-console').classList.toggle('collapsed', state.consoleCollapsed);
      $('btn-toggle-console').textContent = state.consoleCollapsed ? '⌃' : '⌄';
    });

    $('btn-dismiss-error').addEventListener('click', () => {
      state.executionError = null;
      renderConsole();
    });

    $('history-list').addEventListener('click', (e) => {
      const item = e.target.closest('[data-history-idx]');
      if (!item) return;
      const entry = state.history[Number(item.getAttribute('data-history-idx'))];
      if (entry) {
        state.lastExecution = entry.response;
        setConsoleTab('output');
        renderConsole();
      }
    });

    // Submit modal
    $('btn-modal-close').addEventListener('click', closeSubmitModal);
    $('btn-modal-cancel').addEventListener('click', closeSubmitModal);
    $('btn-modal-confirm').addEventListener('click', confirmSubmitSolution);
    $('submit-modal-backdrop').addEventListener('click', (e) => {
      if (e.target === $('submit-modal-backdrop')) closeSubmitModal();
    });

    // Prototype UX Scenarios menu
    $('proto-switcher-toggle').addEventListener('click', () => {
      const menu = $('proto-menu');
      const open = menu.classList.toggle('hidden');
      $('proto-switcher-toggle').setAttribute('aria-expanded', String(!open));
    });

    $('proto-menu').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-scenario]');
      if (btn) triggerScenario(btn.getAttribute('data-scenario'));
    });

    // Global keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('submit-modal-backdrop').classList.contains('hidden')) {
        closeSubmitModal();
        return;
      }
      if (state.view !== 'workspace') return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        runPublicTests();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        $('btn-toggle-sidebar').click();
      }
    });
  }

  function init() {
    bindEvents();
    bindResizers();
    renderCatalog();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
