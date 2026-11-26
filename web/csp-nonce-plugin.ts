import type { Plugin } from 'vite';

const ORIGINAL_SNIPPET = 'if (csp?.nonce) {\n    styleNode.nonce = csp?.nonce;\n  }';
const PATCHED_SNIPPET = `const fallbackNonce = csp?.nonce || document.querySelector('meta[name="workspace-csp-nonce"]')?.getAttribute('content') || '';
  if (fallbackNonce) {
    styleNode.nonce = fallbackNonce;
  }`;

/**
 * Ensures dynamic `<style>` tags injected by `@rc-component/portal` (Modal/Drawer
 * scroll lock) and `@ant-design/cssinjs` (`supportLayer`) inherit the per-request
 * CSP nonce even when an upstream caller omits `{ csp: { nonce } }`.
 */
export function cspNonceDynamicCssPlugin(): Plugin {
  return {
    name: 'workspace-csp-nonce-dynamic-css',
    enforce: 'pre',
    transform(code, id) {
      const normalized = id.replace(/\\/g, '/');
      if (!normalized.includes('@rc-component/util/') || !normalized.endsWith('/Dom/dynamicCSS.js')) {
        return null;
      }
      if (!code.includes(ORIGINAL_SNIPPET)) {
        throw new Error(
          `[workspace-csp-nonce-dynamic-css] Expected snippet not found in ${normalized}; verify upstream CSP nonce support.`,
        );
      }
      return {
        code: code.replace(ORIGINAL_SNIPPET, PATCHED_SNIPPET),
        map: null,
      };
    },
  };
}
