import type { Theme } from '@shared/types'

export function resolveTheme(theme: Theme): 'light' | 'dark' {
  if (theme !== 'system') return theme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/**
 * Applies the configured theme to the document. When the theme follows the
 * operating system, it also stays in sync while the app is open.
 */
export function applyTheme(theme: Theme): () => void {
  if (theme !== 'system') {
    document.documentElement.dataset.theme = theme
    return () => {}
  }
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const update = (): void => {
    document.documentElement.dataset.theme = media.matches ? 'dark' : 'light'
  }
  update()
  media.addEventListener('change', update)
  return () => media.removeEventListener('change', update)
}
