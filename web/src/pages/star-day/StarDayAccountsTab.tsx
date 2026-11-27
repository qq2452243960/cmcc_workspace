import { DownOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Dropdown, Empty, Flex, Input, Select, Space, Table, Typography } from 'antd';
import type { MenuProps, TableColumnsType } from 'antd';
import { useMemo, useState } from 'react';
import { recheckStarDayAccounts, triggerStarDaySignin } from '../../api/starDay';
import type { StarDayAccount, StarDayHistoryEntry } from '../../api/starDay';
import { openAccountManager } from '../../core/events';
import { formatBeijingTime } from '../../core/format';
import { renderStarTag } from './starDayHelpers';
import type { StarDayFeedback } from './useStarDayData';

const { Text } = Typography;

export interface StarDayAccountsTabProps {
  accounts: StarDayAccount[];
  signinEnabled: boolean;
  loading: boolean;
  working: boolean;
  mutate: (action: () => Promise<void>, refreshAfter?: boolean) => Promise<void>;
  onFeedback: (feedback: StarDayFeedback) => void;
  onOpenSms: (account: StarDayAccount) => void;
  onOpenClaim: (loginId: string) => void;
  onOpenGift: (loginId: string) => void;
  onOpenRecords: (title: string, items: StarDayHistoryEntry[]) => void;
}

export function StarDayAccountsTab({
  accounts,
  signinEnabled,
  loading,
  working,
  mutate,
  onFeedback,
  onOpenSms,
  onOpenClaim,
  onOpenGift,
  onOpenRecords,
}: StarDayAccountsTabProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');

  const filteredAccounts = useMemo(() => {
    const term = search.trim().toLowerCase();
    return accounts.filter((a) => {
      if (term && !`${a.name} ${a.phone_masked}`.toLowerCase().includes(term)) return false;
      if (filter === 'unclaimed') return a.month_claimed === false;
      if (filter === 'signed') return a.today_state === 'signed';
      if (filter === 'pending') return a.status === 'active' && a.today_state !== 'signed';
      if (filter === 'attention') {
        return (
          a.status !== 'active'
          || ['login_required', 'failed', 'auth_failed', 'rate_limited'].includes(a.state ?? '')
          || a.today_state === 'ineligible'
        );
      }
      return true;
    });
  }, [accounts, search, filter]);

  const accountColumns: TableColumnsType<StarDayAccount> = [
    {
      title: '账号',
      key: 'account',
      width: 165,
      render: (_, a) => (
        <Flex vertical gap={2}>
          <Text strong>{a.name || a.phone_masked}</Text>
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {a.phone_masked}
          </Text>
        </Flex>
      ),
    },
    {
      title: '今日状态',
      key: 'today',
      width: 125,
      render: (_, a) => {
        const st =
          a.today_state === 'signed'
            ? 'signed'
            : a.status !== 'active' || a.state === 'login_required'
              ? 'login_required'
              : a.state === 'auth_failed'
                ? 'auth_failed'
                : a.state === 'rate_limited'
                  ? 'rate_limited'
                  : a.today_state;
        return renderStarTag(st);
      },
    },
    {
      title: '周期连签',
      key: 'days',
      width: 100,
      render: (_, a) => (
        <Text className="tabular-nums">
          {a.consecutive_days == null ? '—' : `${a.consecutive_days} 天`}
        </Text>
      ),
    },
    {
      title: '本月权益',
      key: 'benefit',
      width: 175,
      render: (_, a) => (
        <Flex vertical gap={2}>
          <div>
            {renderStarTag(
              a.month_claimed === true
                ? 'already_claimed'
                : a.month_claimed === false
                  ? 'pending'
                  : 'unknown',
              a.month_claimed === false ? '本月未领取' : undefined,
            )}
          </div>
          {a.month_claimed === true && (
            <Text type="secondary" style={{ fontSize: 11 }}>
              {a.benefit_name || (a.benefit_id ? `权益 ${a.benefit_id}` : '权益名称待查询')}
              {a.benefit_recipient ? ` · 赠予 ${a.benefit_recipient}` : ''}
            </Text>
          )}
        </Flex>
      ),
    },
    {
      title: '下次执行 / 限制',
      key: 'next',
      width: 175,
      render: (_, a) => {
        if (a.status !== 'active' || a.state === 'login_required') {
          return <Text type="secondary" style={{ fontSize: 12 }}>重新登录后检查</Text>;
        }
        if (a.retry_at) {
          return (
            <Flex vertical gap={2}>
              <Text className="tabular-nums" style={{ fontSize: 12 }}>
                {formatBeijingTime(a.retry_at, 'locale')}
              </Text>
              <Text type="warning" style={{ fontSize: 11 }}>
                {a.retry_reason === 'rate_limited'
                  ? '限流后暂停自动重试'
                  : a.retry_reason === 'ineligible'
                    ? '资格每日检查一次'
                    : '认证每日检查一次'}
              </Text>
            </Flex>
          );
        }
        return (
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {signinEnabled ? formatBeijingTime(a.next_run_at, 'locale') : '未开启'}
          </Text>
        );
      },
    },
    {
      title: '结果',
      dataIndex: 'message',
      key: 'message',
      ellipsis: true,
      render: (msg?: string) => (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {msg || '—'}
        </Text>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 155,
      render: (_, a) => {
        const signDisabled =
          working
          || a.state === 'running'
          || a.state === 'auth_failed'
          || a.status !== 'active'
          || a.state === 'login_required'
          || a.today_state === 'signed'
          || a.today_state === 'ineligible';
        const claimDisabled =
          working
          || a.state === 'running'
          || a.state === 'auth_failed'
          || a.status !== 'active'
          || a.state === 'login_required'
          || a.today_state === 'ineligible';

        const menuItems: MenuProps['items'] = [];
        if (a.status === 'active') {
          menuItems.push({
            key: 'sms',
            label: '短信登录恢复',
            disabled: working || a.state !== 'auth_failed',
            onClick: () => onOpenSms(a),
          });
        }
        if (a.status === 'active' && a.state !== 'auth_failed' && a.retry_at) {
          menuItems.push({
            key: 'recheck',
            label: '重新检查',
            disabled: working,
            onClick: () =>
              void mutate(async () => {
                const res = await recheckStarDayAccounts([a.id]);
                onFeedback({ type: 'success', text: res.message });
              }),
          });
        }
        if (a.month_claimed !== true) {
          menuItems.push(
            {
              key: 'claim',
              label: '立即领取权益',
              disabled: claimDisabled,
              onClick: () => onOpenClaim(a.id),
            },
            {
              key: 'gift',
              label: '赠送权益',
              disabled: claimDisabled,
              onClick: () => onOpenGift(a.id),
            },
          );
        }
        menuItems.push({
          key: 'records',
          label: '执行记录',
          onClick: () =>
            onOpenRecords(`${a.name || a.phone_masked} · 执行记录`, [...(a.history ?? [])].reverse()),
        });
        if (a.status !== 'active' || a.state === 'login_required') {
          menuItems.push({
            key: 'relogin',
            label: '共享账号重新登录',
            onClick: () => openAccountManager({ reloginId: a.id }),
          });
        }

        return (
          <Space size={4}>
            <Button
              size="small"
              type="primary"
              disabled={signDisabled}
              onClick={() =>
                void mutate(async () => {
                  const res = await triggerStarDaySignin([a.id]);
                  onFeedback({ type: 'success', text: res.message });
                })
              }
            >
              签到
            </Button>
            <Dropdown menu={{ items: menuItems }} trigger={['click']}>
              <Button size="small" icon={<DownOutlined />} iconPlacement="end">
                更多
              </Button>
            </Dropdown>
          </Space>
        );
      },
    },
  ];

  return (
    <Flex vertical gap={12}>
      <Flex align="center" justify="space-between" wrap gap={8}>
        <Space wrap>
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索账号备注或手机号"
            style={{ width: 200 }}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Select
            size="small"
            style={{ width: 150 }}
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '全部账号' },
              { value: 'pending', label: '今日待签到' },
              { value: 'signed', label: '今日已签到' },
              { value: 'unclaimed', label: '本月未领权益' },
              { value: 'attention', label: '需关注' },
            ]}
          />
        </Space>
        <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
          显示 {filteredAccounts.length} / {accounts.length} · 今日已签{' '}
          {accounts.filter((a) => a.today_state === 'signed').length} 个
        </Text>
      </Flex>

      <Table
        rowKey="id"
        size="small"
        tableLayout="fixed"
        loading={loading}
        columns={accountColumns}
        dataSource={filteredAccounts}
        pagination={false}
        scroll={{ x: 960 }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="暂无符合条件的账号"
            />
          ),
        }}
      />
    </Flex>
  );
}
