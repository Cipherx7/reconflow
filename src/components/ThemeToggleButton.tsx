import React from 'react';
import { Moon, Sun } from 'lucide-react';
import type { ThemeMode, ThemeTransitionOrigin } from '../utils/themeTransition';
import { extractOriginFromEvent } from '../utils/themeTransition';

interface ThemeToggleButtonProps {
  theme: ThemeMode;
  onToggle: (origin?: ThemeTransitionOrigin) => void;
  className?: string;
}

export const ThemeToggleButton: React.FC<ThemeToggleButtonProps> = ({
  theme,
  onToggle,
  className = '',
}) => {
  const isDark = theme === 'dark';
  const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';

  return (
    <button
      type="button"
      onClick={(e) => onToggle(extractOriginFromEvent(e))}
      data-testid="theme-toggle-btn"
      aria-label={label}
      title={label}
      className={`relative inline-flex items-center justify-center overflow-hidden ${className}`}
    >
      <span className="relative block w-3.5 h-3.5" aria-hidden="true">
        <Sun
          className={`absolute inset-0 w-3.5 h-3.5 transition-all duration-300 ease-out ${
            isDark
              ? 'opacity-100 rotate-0 scale-100'
              : 'opacity-0 -rotate-90 scale-50'
          }`}
        />
        <Moon
          className={`absolute inset-0 w-3.5 h-3.5 transition-all duration-300 ease-out ${
            isDark
              ? 'opacity-0 rotate-90 scale-50'
              : 'opacity-100 rotate-0 scale-100'
          }`}
        />
      </span>
    </button>
  );
};
