import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { localStoryboardPlugin } from './src/server/localApiPlugin';

export default defineConfig({
  plugins: [react(), localStoryboardPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5174
  },
  test: {
    // The npm package only ships types. Obsidian supplies the runtime in the plugin.
    alias: { obsidian: fileURLToPath(new URL('./tests/obsidianMock.ts', import.meta.url)) },
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}']
  }
});
