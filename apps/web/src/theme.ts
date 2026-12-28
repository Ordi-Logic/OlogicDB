import type { Theme } from '@ologicdb/shared';

export const storedTheme = () => (localStorage.getItem('theme') as Theme | null) ?? 'system';

export function applyTheme(theme: Theme) {
  localStorage.setItem('theme', theme);
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
