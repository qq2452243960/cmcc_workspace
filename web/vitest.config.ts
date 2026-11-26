import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { cspNonceDynamicCssPlugin } from './csp-nonce-plugin';

export default defineConfig({
  plugins: [cspNonceDynamicCssPlugin(), react()],
  resolve: {
    alias: [
      { find: /^antd$/, replacement: 'antd/es/index.js' },
      { find: /^@rc-component\/dialog$/, replacement: '@rc-component/dialog/es/index.js' },
      { find: /^@rc-component\/drawer$/, replacement: '@rc-component/drawer/es/index.js' },
      { find: /^@rc-component\/portal$/, replacement: '@rc-component/portal/es/index.js' },
      { find: /^@rc-component\/util$/, replacement: '@rc-component/util/es/index.js' },
    ],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    server: {
      deps: {
        inline: [/^antd/, /^@ant-design\//, /^@rc-component\//],
      },
    },
  },
});
