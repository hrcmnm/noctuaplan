// Applies the saved theme before first paint so dark mode never flashes white.
// This is a classic script so it runs even where a strict Content Security
// Policy blocks inline scripts.
;(function () {
  try {
    var mode = localStorage.getItem('noctuaplan.theme') || 'dark'
    var dark = mode === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : mode !== 'light'
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.style.background = dark ? '#1e1e1e' : '#ffffff'
  } catch (e) {
    document.documentElement.dataset.theme = 'dark'
  }
})()
