import { defineConfig } from 'vite';

// Relatívne cesty, aby build fungoval aj v podpriečinku na GitHub Pages.
export default defineConfig({
  base: './',
  build: { target: 'es2022' },
});
