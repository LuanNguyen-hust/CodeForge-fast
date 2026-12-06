(function (global) {
  'use strict';

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function detectLanguage(filePath) {
    if (!filePath) return 'plain';
    const lower = filePath.toLowerCase();
    if (lower.endsWith('.py')) return 'python';
    if (
      lower.endsWith('.cpp') ||
      lower.endsWith('.cc') ||
      lower.endsWith('.cxx') ||
      lower.endsWith('.hpp') ||
      lower.endsWith('.hh') ||
      lower.endsWith('.h')
    ) {
      return 'cpp';
    }
    if (lower.endsWith('.toml')) return 'toml';
    if (lower.endsWith('cmakelists.txt') || lower.endsWith('.cmake')) return 'cmake';
    return 'plain';
  }

  const GRAMMARS = {
    python: {
      regex:
        /(#[^\n]*)|((?:\b[fFrRbBuU]{1,2})?(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'))|(@[A-Za-z_][A-Za-z0-9_.]*)|(\b(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b)|(\b(?:True|False|None)\b)|(\b(?:self|cls)\b)|(\b(?:int|float|str|bool|list|dict|set|tuple|bytes|Exception|TimeoutError|NotImplementedError|AssertionError|ValueError|RuntimeError|KeyError)\b|\b[A-Z][A-Za-z0-9_]*\b)|(\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[A-Za-z_]\w*(?=\s*\())|(->|==|!=|<=|>=|\+=|-=|\*=|\/=|[=<>+\-*\/])/g,
      kinds: [
        'comment',
        'string',
        'decorator',
        'keyword',
        'constant',
        'property',
        'type',
        'number',
        'function',
        'operator',
      ],
    },
    cpp: {
      regex:
        /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(#\s*include\s+<[^>\n]+>)|(#\s*(?:include|pragma|define|undef|ifdef|ifndef|endif|if|else|elif)\b)|("(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|(\b(?:alignas|alignof|auto|bool|break|case|catch|char|class|const|constexpr|continue|default|delete|do|double|else|enum|explicit|extern|float|for|friend|if|inline|int|long|mutable|namespace|new|noexcept|operator|private|protected|public|return|short|signed|sizeof|static|struct|switch|template|this|throw|try|typedef|typename|unsigned|using|virtual|void|volatile|while)\b)|(\b(?:true|false|nullptr)\b)|(\b(?:std|uint8_t|uint16_t|uint32_t|uint64_t|int8_t|int16_t|int32_t|int64_t|size_t|mutex|lock_guard|scoped_lock|atomic|string|vector)\b|\b[A-Z][A-Za-z0-9_]*\b)|(\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?[uUlLfF]*)\b)|(\b[A-Za-z_]\w*(?=\s*\())|(::|->|==|!=|<=|>=|&&|\|\||\+=|-=|[=<>+\-*\/&])/g,
      kinds: [
        'comment',
        'cpp-include',
        'decorator',
        'string',
        'keyword',
        'constant',
        'type',
        'number',
        'function',
        'operator',
      ],
    },
    toml: {
      regex:
        /(#[^\n]*)|(\[[^\]\n]+\])|("(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|(\b(?:true|false)\b)|(\b[A-Za-z_][A-Za-z0-9_-]*(?=\s*=))|(\b\d+(?:\.\d+)?\b)/g,
      kinds: ['comment', 'decorator', 'string', 'constant', 'property', 'number'],
    },
    cmake: {
      regex:
        /(#[^\n]*)|("(?:\\[\s\S]|[^"\\\n])*")|(\b[a-zA-Z_]\w*(?=\s*\())|(\b[A-Z][A-Z0-9_]{1,}\b)|(\b\d+(?:\.\d+)*\b)/g,
      kinds: ['comment', 'string', 'function', 'keyword', 'number'],
    },
  };

  function tokenize(code, grammar) {
    if (!code) return '';
    grammar.regex.lastIndex = 0;
    let out = '';
    let lastIdx = 0;
    let match;

    while ((match = grammar.regex.exec(code)) !== null) {
      if (match.index > lastIdx) {
        out += escapeHtml(code.slice(lastIdx, match.index));
      }
      const full = match[0];
      if (full.length === 0) {
        grammar.regex.lastIndex++;
        continue;
      }

      let kind = null;
      for (let g = 1; g < match.length; g++) {
        if (match[g] !== undefined) {
          kind = grammar.kinds[g - 1];
          break;
        }
      }

      if (kind === 'cpp-include') {
        const parts = full.match(/^(\s*#\s*include)(\s+)(<[^>\n]+>)$/);
        if (parts) {
          out += `<span class="tok-decorator">${escapeHtml(parts[1])}</span>${escapeHtml(parts[2])}<span class="tok-string">${escapeHtml(parts[3])}</span>`;
        } else {
          out += `<span class="tok-decorator">${escapeHtml(full)}</span>`;
        }
      } else if (kind) {
        out += `<span class="tok-${kind}">${escapeHtml(full)}</span>`;
      } else {
        out += escapeHtml(full);
      }

      lastIdx = grammar.regex.lastIndex;
    }

    if (lastIdx < code.length) {
      out += escapeHtml(code.slice(lastIdx));
    }
    return out;
  }

  function highlight(code, filePath) {
    if (!code) return '';
    const lang = detectLanguage(filePath);
    const grammar = GRAMMARS[lang];
    if (!grammar) return escapeHtml(code);
    return tokenize(code, grammar);
  }

  function highlightDiff(diffText) {
    if (!diffText) return '';
    return diffText
      .split('\n')
      .map((line) => {
        const safe = escapeHtml(line);
        if (line.startsWith('+++') || line.startsWith('---')) {
          return `<span class="diff-line-meta">${safe}</span>`;
        }
        if (line.startsWith('@@')) {
          return `<span class="diff-line-hunk">${safe}</span>`;
        }
        if (line.startsWith('+')) {
          return `<span class="diff-line-add">${safe}</span>`;
        }
        if (line.startsWith('-')) {
          return `<span class="diff-line-del">${safe}</span>`;
        }
        return safe;
      })
      .join('\n');
  }

  global.CodeForgeProto = global.CodeForgeProto || {};
  global.CodeForgeProto.SyntaxHighlighter = {
    detectLanguage,
    highlight,
    highlightDiff,
  };
})(window);
