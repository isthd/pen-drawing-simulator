import { defineConfig } from 'vite';

// GitHub Pages ではリポジトリ名がパスになるため base を合わせる
export default defineConfig({
  base: process.env.NODE_ENV === 'production' ? '/pen-drawing-simulator/' : '/',
  worker: { format: 'es' },
  build: { target: 'es2020' },
});
