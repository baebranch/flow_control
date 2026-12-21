// Follows the OS light/dark setting. One attribute pair drives both Bootstrap
// (data-bs-theme) and React Flow (data-theme), so the canvas and the UI never disagree.
export type ColorMode = 'light' | 'dark';

export function applyTheme(mode: ColorMode, root: HTMLElement = document.documentElement): void {
  root.setAttribute('data-bs-theme', mode);
  root.setAttribute('data-theme', mode);
}

/** Applies the system color mode now and whenever it changes. Returns an unsubscribe function. */
export function followSystemTheme(win: Window = window): () => void {
  const query = win.matchMedia('(prefers-color-scheme: dark)');
  const update = () => applyTheme(query.matches ? 'dark' : 'light', win.document.documentElement);
  update();
  query.addEventListener('change', update);
  return () => query.removeEventListener('change', update);
}
