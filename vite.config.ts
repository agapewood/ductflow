import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // relative asset paths, so the built bundle works from a domain root, a subpath
  // (e.g. GitHub Pages /repo/), or opened from disk — not just '/'.
  base: './',
  server: {
    port: 5173,
  },
});
