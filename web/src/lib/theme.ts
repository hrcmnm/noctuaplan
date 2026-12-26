export type ThemeMode = 'light' | 'dark' | 'system'

const KEY = 'noctuaplan.theme'
const modes: ThemeMode[] = ['light', 'dark', 'system']
const media = matchMedia('(prefers-color-scheme: dark)')

export function themeMode(): ThemeMode {
  const saved = localStorage.getItem(KEY)
  return modes.includes(saved as ThemeMode) ? (saved as ThemeMode) : 'dark'
}

function apply() {
  const mode = themeMode()
  const dark = mode === 'system' ? media.matches : mode !== 'light'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.documentElement.style.background = dark ? '#1e1e1e' : '#ffffff'
}

export function setThemeMode(mode: ThemeMode) {
  localStorage.setItem(KEY, mode)
  apply()
}

export function cycleThemeMode(): ThemeMode {
  const next = modes[(modes.indexOf(themeMode()) + 1) % modes.length]
  setThemeMode(next)
  return next
}

media.addEventListener('change', () => {
  if (themeMode() === 'system') apply()
})
