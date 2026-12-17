import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Native-shell plugins (Tauri, Capacitor) are loaded lazily by src/lib/platform and only
// exist in the shell builds. When one is not installed (the plain web build), leave the
// import unresolved: the platform adapter catches the failed import and falls back.
const require = createRequire(import.meta.url);
const NATIVE_PLUGIN = /^(@capacitor\/|@tauri-apps\/|@aparajita\/capacitor-secure-storage)/;
const notInstalled = (id: string) => {
  if (!NATIVE_PLUGIN.test(id)) return false;
  try {
    require.resolve(id);
    return false;
  } catch {
    return true;
  }
};

// Pull the canonical version string from package.json so the About
// modal, the AdminAccountMenu footer, and `platform.info.appVersion`
// all surface the same value without manual drift.
const pkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [react()],
    resolve: {
      alias: { '@': path.resolve(__dirname, 'src') },
    },

    // Tauri + Capacitor expect the dev server on a stable host/port.
    // 1420 is the Tauri convention; we keep 5173 to match `npm run dev`
    // and configure the Tauri shell to point at it (Batch 25).
    server: {
      port: Number(env.VITE_DEV_PORT) || 5173,
      // Loopback by default. Set VITE_DEV_HOST=0.0.0.0 to test on a phone (with a backend
      // that requires sign-in — local mode has none).
      host: env.VITE_DEV_HOST || '127.0.0.1',
      strictPort: true,
      // Same-origin API in development: the app calls /api/... and Vite forwards it to the
      // backend. The Host header is kept (no changeOrigin), so the backend's host and
      // origin checks see the browser's real values.
      proxy: {
        '/api': { target: env.VITE_PROXY_TARGET || 'http://127.0.0.1:8000', changeOrigin: false },
      },
    },
    preview: {
      port: 4173,
      host: true,
    },

    // Inject the canonical version + an explicit "ag" build channel so
    // every shell can read `import.meta.env.APP_VERSION` and
    // `import.meta.env.AG_BUILD_CHANNEL` (set per shell in CI).
    define: {
      'import.meta.env.APP_VERSION':      JSON.stringify(pkg.version),
      'import.meta.env.AG_BUILD_CHANNEL': JSON.stringify(env.AG_BUILD_CHANNEL ?? 'web'),
    },

    build: {
      // Tauri 2 webviews on macOS / Windows / Linux ship a recent
      // Chromium / WebKit; we can target ES2022 safely.
      target: 'es2022',
      emptyOutDir: true,
      chunkSizeWarningLimit: 600,
      rollupOptions: { external: notInstalled },
    },
  };
});
