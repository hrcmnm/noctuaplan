import { svelte } from '@sveltejs/vite-plugin-svelte'
import { svelteTesting } from '@testing-library/svelte/vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [svelte()],
  cacheDir: process.env.VITE_CACHE_DIR,
  test: {
    projects: [
      { extends: true, test: { name: 'unit', environment: 'node', include: ['src/{lib,utils}/**/*.test.ts'] } },
      {
        extends: true,
        plugins: [svelteTesting()],
        test: { name: 'components', environment: 'jsdom', include: ['src/components/**/*.test.ts'], setupFiles: ['src/components/test-setup.ts'] },
      },
    ],
    coverage: { provider: 'v8', include: ['src/**/*.{ts,svelte}'], exclude: ['src/**/*.test.ts', 'src/components/test-*.ts', 'src/lib/fixtures.ts', 'src/main.ts'], reporter: ['text-summary', 'text'] },
  },
  build: { license: { fileName: 'third-party-licenses.md' } },
  server: {
    // Dependencies are installed one level up inside the dev container.
    fs: { allow: ['..'] },
    headers: { 'Content-Security-Policy': "frame-src 'self'" },
    proxy: {
      '/api': { target: process.env.API_URL ?? 'http://127.0.0.1:8080' },
      '/plugins/': { target: process.env.API_URL ?? 'http://127.0.0.1:8080' },
    },
  },
})
