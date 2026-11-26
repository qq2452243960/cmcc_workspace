import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { cspNonceDynamicCssPlugin } from './csp-nonce-plugin';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  base: '/static/ui/',
  plugins: [cspNonceDynamicCssPlugin(), react()],
  build: {
    outDir: resolve(rootDir, '../static/ui'),
    emptyOutDir: true,
    manifest: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        'p0-sandbox': resolve(rootDir, 'src/entries/p0-sandbox.tsx'),
        home: resolve(rootDir, 'src/entries/home.tsx'),
        'lingxi-tasks': resolve(rootDir, 'src/entries/lingxi-tasks.tsx'),
        accounts: resolve(rootDir, 'src/entries/accounts.tsx'),
        'account-bridge': resolve(rootDir, 'src/entries/account-bridge.tsx'),
        information: resolve(rootDir, 'src/entries/information.tsx'),
        platforms: resolve(rootDir, 'src/entries/platforms.tsx'),
        'lingxi-chat': resolve(rootDir, 'src/entries/lingxi-chat.tsx'),
        checkin: resolve(rootDir, 'src/entries/checkin.tsx'),
        'monthly-coupon': resolve(rootDir, 'src/entries/monthly-coupon.tsx'),
        'net-age': resolve(rootDir, 'src/entries/net-age.tsx'),
        'star-day': resolve(rootDir, 'src/entries/star-day.tsx'),
        coupons: resolve(rootDir, 'src/entries/coupons.tsx'),
        'mobile-rights': resolve(rootDir, 'src/entries/mobile-rights.tsx'),
        'member-benefits': resolve(rootDir, 'src/entries/member-benefits.tsx'),
        recharge: resolve(rootDir, 'src/entries/recharge.tsx'),
        access: resolve(rootDir, 'src/entries/access.tsx'),
        'feature-disabled': resolve(rootDir, 'src/entries/feature-disabled.tsx'),
      },
      output: {
        manualChunks(id) {
          if (
            id.includes('/node_modules/react/')
            || id.includes('/node_modules/react-dom/')
            || id.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (id.includes('/node_modules/@ant-design/icons-svg')) {
            return 'vendor-icons-svg';
          }
          if (
            id.includes('/node_modules/antd/')
            || id.includes('/node_modules/@ant-design/')
            || id.includes('/node_modules/@rc-component/')
            || id.includes('/node_modules/rc-')
            || id.includes('/node_modules/dayjs/')
          ) {
            return 'vendor-antd';
          }
          if (id.includes('/src/core/events')) {
            return 'workspace-events';
          }
          if (
            id.includes('/src/core/providers')
            || id.includes('/src/core/theme.ts')
          ) {
            return 'workspace-providers';
          }
          if (id.includes('/src/core/')) {
            return 'workspace-core';
          }
          if (id.includes('/src/shell/')) {
            return 'workspace-shell';
          }
          return undefined;
        },
      },
    },
  },
});
