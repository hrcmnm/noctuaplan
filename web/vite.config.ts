import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [svelte()],
  cacheDir: process.env.VITE_CACHE_DIR,
  build: { license: { fileName: 'third-party-licenses.md' } },
  server: {
    // Dependencies are installed one level up inside the dev container.
    fs: { allow: ['..'] },
    proxy: { '/api': { target: process.env.API_URL ?? 'http://127.0.0.1:8080' } },
  },
})
