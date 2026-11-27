import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProviders } from '../core/providers';
import { LingxiChatPage } from '../pages/lingxi-chat/LingxiChatPage';
import { LingxiTasksPage } from '../pages/lingxi-tasks/LingxiTasksPage';

const MOCK_FEATURES = [
  {
    id: 'lingxi',
    title: '灵犀对话',
    home: '/lingxi',
    enabled: true,
    state: 'running',
    temporary: false,
    active: true,
    can_delete: false,
    navigation: 'main',
  },
];

const MOCK_ACCOUNTS = [
  {
    id: 'acc-1',
    name: '测试主号',
    phone_masked: '138****0001',
    logged_in: true,
    status: 'active',
    message: 'APP 会话已维护',
  },
  {
    id: 'acc-2',
    name: '测试副号',
    phone_masked: '138****0002',
    logged_in: true,
    status: 'active',
    message: 'APP 会话已维护',
  },
];

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function installMeta(workspace: string) {
  document.head.innerHTML = '';
  const featuresMeta = document.createElement('meta');
  featuresMeta.name = 'workspace-features';
  featuresMeta.content = JSON.stringify(MOCK_FEATURES);
  const pageMeta = document.createElement('meta');
  pageMeta.name = 'workspace-page';
  pageMeta.content = JSON.stringify({ routeKey: workspace, workspace, feature: 'lingxi' });
  const networkMeta = document.createElement('meta');
  networkMeta.name = 'workspace-network';
  networkMeta.content = JSON.stringify({
    active: { ipv4: true, ipv6: false },
    listening: { ipv4: ['http://127.0.0.1:5500/'], ipv6: [] },
  });
  document.head.append(featuresMeta, pageMeta, networkMeta);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.head.innerHTML = '';
});

describe('Lingxi API fetch workflows (Chat batch broadcast & Scheduled API sync)', () => {
  it('fetches API candidates in /lingxi, renders sanitized description as plain text, and broadcasts one candidate to multiple accounts', async () => {
    installMeta('lingxi-chat');
    const posts: Array<{ url: string; body: unknown }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method === 'POST') posts.push({ url, body });

      if (url === '/api/logins') {
        return jsonResponse({ accounts: MOCK_ACCOUNTS, active_id: 'acc-1', storage: 'sqlite', warning: '' });
      }
      if (url === '/api/login/select') {
        return jsonResponse({ has_credentials: true, verified: true, phone_masked: '138****0001' });
      }
      if (url.startsWith('/api/status')) {
        return jsonResponse({ has_credentials: true, verified: true, phone_masked: '138****0001' });
      }
      if (url === '/api/lingxi/settings') {
        return jsonResponse({
          settings: { concurrency: 256, running: 0, queued: 0 },
          api_sync: {
            enabled: true,
            source: { url: 'https://api.example.com/lingxi/feed', method: 'GET', response_type: 'standard', timeout_seconds: 5 },
            source_summary: { url_display: 'https://api.example.com/lingxi/feed', method: 'GET', response_type: 'standard' },
            fetch_time: '09:30',
            default_run_time: '10:00:00',
            default_repeat_count: 3,
            default_interval: 1,
            account_scope: 'all',
            login_ids: [],
            auto_fetch_content_before_send: false,
            last_fetch_date: '',
            last_fetched_at: '',
            last_status: 'idle',
            last_message: '',
            last_description: '',
            syncing: false,
          },
        });
      }
      if (url === '/api/lingxi/content-source/test') {
        return jsonResponse({
          ok: true,
          purpose: 'feed',
          url_display: 'https://api.example.com/lingxi/feed',
          http_status: 200,
          elapsed_ms: 88,
          items: [
            {
              id: '20261117-1000',
              title: '10点场 · 灵犀带你省',
              content: '#甘蔗节节高',
              run_at: '2026-11-17T10:00:00+08:00',
              description: "💌灵犀带你省\n<a href='javascript:alert(1)'>点我打开</a>\n领9元话费券",
            },
          ],
          description: '💌灵犀带你省',
        });
      }
      if (url === '/api/lingxi/chat/batch/start') {
        return jsonResponse({
          message: '已开始向 2 个账号批量发送',
          batch: {
            id: 'batch-1',
            state: 'completed',
            title: '10点场 · 灵犀带你省',
            content: '#甘蔗节节高',
            description: '💌灵犀带你省',
            created_at: '2026-11-17T10:00:00+08:00',
            updated_at: '2026-11-17T10:00:02+08:00',
            finished_at: '2026-11-17T10:00:02+08:00',
            total: 2,
            waiting_count: 0,
            sending_count: 0,
            success_count: 2,
            failed_count: 0,
            cancelled_count: 0,
            items: [
              {
                login_id: 'acc-1',
                account_name: '测试主号',
                phone_masked: '138****0001',
                status: 'success',
                sent_at: '2026-11-17T10:00:00+08:00',
                finished_at: '2026-11-17T10:00:01+08:00',
                text: '主号已参与活动',
                cards: [],
                truncated: false,
                error: '',
              },
              {
                login_id: 'acc-2',
                account_name: '测试副号',
                phone_masked: '138****0002',
                status: 'success',
                sent_at: '2026-11-17T10:00:00+08:00',
                finished_at: '2026-11-17T10:00:02+08:00',
                text: '副号已参与活动',
                cards: [],
                truncated: false,
                error: '',
              },
            ],
          },
        });
      }
      if (url === '/api/navigation/issues') {
        return jsonResponse({ counts: {}, coupon_reminders: { accounts: {}, total: 0 }, member_benefit_counts: {}, net_age_counts: {}, checked_at: '' });
      }
      if (url === '/api/updates') {
        return jsonResponse({ current_version: '1.9.0', platform: 'source', available: false, checking: false, checked_at: 0, next_check_at: 0, error: '', retry_after: 0, release: null, recommended: null, releases_url: '' });
      }
      return jsonResponse({});
    });

    const user = userEvent.setup();
    render(
      <WorkspaceProviders nonce="chat-batch-nonce" motion={false}>
        <LingxiChatPage />
      </WorkspaceProviders>,
    );

    const openBtn = await screen.findByText('API 批量群发');
    await waitFor(() => expect(openBtn.closest('button')).not.toBeDisabled());
    await user.click(openBtn);

    const drawer = await screen.findByRole('dialog');
    await waitFor(() =>
      expect((within(drawer).getByLabelText('即时批量 API 地址') as HTMLInputElement).value).toBe(
        'https://api.example.com/lingxi/feed',
      ),
    );

    await user.click(within(drawer).getByText('获取候选'));
    expect(await within(drawer).findByText('10点场 · 灵犀带你省')).toBeInTheDocument();
    // XSS check: raw <a href='javascript:...'> in description must NOT create an <a> element
    expect(drawer.querySelector('a[href^="javascript:"]')).toBeNull();

    // Select all active accounts and confirm broadcast of single candidate
    await user.click(within(drawer).getByText('全选有效账号'));
    await user.click(within(drawer).getByText('确认批量发送'));

    await waitFor(() =>
      expect(posts.some((p) => p.url === '/api/lingxi/chat/batch/start')).toBe(true),
    );
    const batchCall = posts.find((p) => p.url === '/api/lingxi/chat/batch/start')!;
    expect(batchCall.body).toMatchObject({
      login_ids: ['acc-1', 'acc-2'],
      content: '#甘蔗节节高',
    });
    expect(await within(drawer).findByText('主号已参与活动')).toBeInTheDocument();
    expect(within(drawer).getByText('副号已参与活动')).toBeInTheDocument();
  });

  it('configures daily 09:30 API sync in SendSettingsModal and creates API content/time task in LingxiTasksPage', async () => {
    installMeta('lingxi-tasks');
    const posts: Array<{ url: string; body: unknown }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method === 'POST') posts.push({ url, body });

      if (url === '/api/logins') {
        return jsonResponse({ accounts: MOCK_ACCOUNTS, active_id: 'acc-1', storage: 'sqlite', warning: '' });
      }
      if (url === '/api/lingxi/tasks') {
        return jsonResponse({
          tasks: [],
          warning: '',
          server_time: '2026-11-17T09:00:00+08:00',
          settings: { concurrency: 256, running: 0, queued: 0 },
          api_sync: {
            enabled: true,
            source_summary: { url_display: 'https://api.example.com/daily', method: 'GET', response_type: 'standard' },
            fetch_time: '09:30',
            default_run_time: '10:00:00',
            default_repeat_count: 3,
            default_interval: 1,
            account_scope: 'all',
            login_ids: [],
            auto_fetch_content_before_send: false,
            last_fetch_date: '2026-11-17',
            last_fetched_at: '2026-11-17T09:30:00+08:00',
            last_status: 'synced',
            last_message: '已同步 1 条活动',
            last_description: '💌灵犀带你省，今日口令 #甘蔗节节高',
            syncing: false,
          },
        });
      }
      if (url === '/api/lingxi/settings' && method === 'GET') {
        return jsonResponse({
          settings: { concurrency: 256, running: 0, queued: 0 },
          api_sync: {
            enabled: false,
            source: null,
            source_summary: null,
            fetch_time: '09:30',
            default_run_time: '10:00:00',
            default_repeat_count: 3,
            default_interval: 1,
            account_scope: 'all',
            login_ids: [],
            auto_fetch_content_before_send: false,
            last_fetch_date: '',
            last_fetched_at: '',
            last_status: 'idle',
            last_message: '',
            last_description: '',
            syncing: false,
          },
        });
      }
      if (url === '/api/lingxi/settings' && method === 'POST') {
        return jsonResponse({
          settings: { concurrency: 256, running: 0, queued: 0 },
          message: '发送设置已保存并立即生效',
        });
      }
      if (url === '/api/lingxi/tasks/save') {
        return jsonResponse({ ids: ['task-api-1'], message: '已保存灵犀定时发送任务' });
      }
      if (url === '/api/navigation/issues') {
        return jsonResponse({ counts: {}, coupon_reminders: { accounts: {}, total: 0 }, member_benefit_counts: {}, net_age_counts: {}, checked_at: '' });
      }
      if (url === '/api/updates') {
        return jsonResponse({ current_version: '1.9.0', platform: 'source', available: false, checking: false, checked_at: 0, next_check_at: 0, error: '', retry_after: 0, release: null, recommended: null, releases_url: '' });
      }
      return jsonResponse({});
    });

    const user = userEvent.setup();
    render(
      <WorkspaceProviders nonce="tasks-api-nonce" motion={false}>
        <LingxiTasksPage />
      </WorkspaceProviders>,
    );

    // Daily sync banner visible with collapsible description
    expect(await screen.findByText('每日 09:30 自动从 API 获取')).toBeInTheDocument();
    expect(screen.getByText('今日活动说明')).toBeInTheDocument();

    // Open SendSettingsModal and configure custom daily fetch time 09:45
    await user.click(screen.getByText('发送设置'));
    const settingsModal = await screen.findByRole('dialog');
    await user.click(within(settingsModal).getByRole('switch'));
    fireEvent.change(within(settingsModal).getByLabelText('定时同步 API 地址'), {
      target: { value: 'https://api.example.com/daily' },
    });
    fireEvent.change(within(settingsModal).getByLabelText('每日获取时间'), {
      target: { value: '09:45' },
    });
    await user.click(within(settingsModal).getByText('保存设置'));

    await waitFor(() =>
      expect(posts.some((p) => p.url === '/api/lingxi/settings')).toBe(true),
    );
    const settingsCall = posts.find((p) => p.url === '/api/lingxi/settings')!;
    expect(settingsCall.body).toMatchObject({
      concurrency: 256,
      api_sync: {
        enabled: true,
        fetch_time: '09:45',
        default_run_time: '10:00:00',
        account_scope: 'all',
        source: { url: 'https://api.example.com/daily', method: 'GET', response_type: 'standard' },
      },
    });

    // Open New Task modal, switch content & time to API mode (shared source) and save
    await user.click(screen.getByText('新建任务'));
    const editorModal = await screen.findByRole('dialog');
    const apiTabs = within(editorModal).getAllByText('从 API 获取');
    await user.click(apiTabs[0]!);
    fireEvent.change(within(editorModal).getByLabelText('内容 API 地址'), {
      target: { value: 'https://api.example.com/word' },
    });
    await user.click(apiTabs[1]!);
    await user.click(within(editorModal).getByText('保存预约'));

    await waitFor(() =>
      expect(posts.some((p) => p.url === '/api/lingxi/tasks/save')).toBe(true),
    );
    const saveCall = posts.find((p) => p.url === '/api/lingxi/tasks/save')!;
    expect(saveCall.body).toMatchObject({
      login_ids: ['acc-1'],
      content_mode: 'api',
      time_mode: 'api',
      content_source: { url: 'https://api.example.com/word', method: 'GET', response_type: 'standard' },
      schedule_source: { url: 'https://api.example.com/word', same_as_content: true },
    });
  });
});
