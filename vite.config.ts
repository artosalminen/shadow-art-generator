import { defineConfig } from 'vite';

// Relative base: the site is served from slmnn.fi/shadow-art-generator/.
export default defineConfig({ base: './', build: { chunkSizeWarningLimit: 900 } });
