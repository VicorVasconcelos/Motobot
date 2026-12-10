import { defineConfig } from 'vite';
export default defineConfig({ server: { proxy: { '/api': 'http://127.0.0.1:3012', '/consent': 'http://127.0.0.1:3012', '/w': 'http://127.0.0.1:3012', '/master/api': 'http://127.0.0.1:3012', '/bot-api': 'http://127.0.0.1:3012' } }, build: { outDir: 'dist', assetsInlineLimit: file => (file.endsWith('.woff2') ? false : undefined) } });
