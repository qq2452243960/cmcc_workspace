(() => {
  'use strict';
  const nav = document.getElementById('workspace-navigation');
  if (!nav) return;
  const needsPageCounts = () => Boolean(document.getElementById('member-accounts') || document.getElementById('age-accounts'));
  let loading = false, pending = false;

  async function refresh() {
    if (document.hidden || !needsPageCounts()) return;
    if (loading) { pending = true; return; }
    loading = true;
    try {
      const response = await fetch('/api/navigation/issues');
      if (!response.ok) return;
      const result = await response.json();
      if (document.getElementById('member-accounts')) {
        window.dispatchEvent(new CustomEvent('member-benefit-counts-updated', {detail: result.member_benefit_counts || {}}));
      }
      if (document.getElementById('age-accounts')) {
        window.dispatchEvent(new CustomEvent('net-age-counts-updated', {detail: result.net_age_counts || {}}));
      }
    } catch { /* Retain the last confirmed counts while reconnecting. */ }
    finally {
      loading = false;
      if (pending) { pending = false; refresh(); }
    }
  }

  window.addEventListener('focus', refresh);
  window.addEventListener('shared-accounts-changed', refresh);
  window.addEventListener('accounts-changed', refresh);
  window.addEventListener('member-benefits-changed', refresh);
  window.addEventListener('net-age-counts-changed', refresh);
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 10000);
  refresh();
})();
