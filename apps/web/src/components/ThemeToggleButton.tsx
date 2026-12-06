'use client';

import { useTheme } from '../hooks/use-theme';

export function ThemeToggleButton() {
  const { theme, toggleTheme } = useTheme();
  const glyph = theme === 'dark' ? '☀' : '☾';

  return (
    <button
      type="button"
      className="icon-btn"
      onClick={toggleTheme}
      title="Toggle Dark/Light Theme"
      aria-label="Toggle color theme"
    >
      <span className="theme-icon" aria-hidden="true">
        {glyph}
      </span>
    </button>
  );
}
