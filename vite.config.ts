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
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}']
  }
});
