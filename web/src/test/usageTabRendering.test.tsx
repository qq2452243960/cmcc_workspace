import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageResponse } from '../api/information';
import { WorkspaceProviders } from '../core/providers';
import { UsageTab } from '../pages/information/UsageTab';

afterEach(() => {
  cleanup();
});

const SAMPLE_USAGE: UsageResponse = {
  account: {
    id: '4e64cbfdf3e46df27e3327ad54a90fcd',
    name: '030',
    phone_masked: '157****6030',
    logged_in: true,
    status: 'active',
    credential_revision: 105,
    checked_at: 1795760166.844438,
    message: 'APP 会话已维护，业务使用最新凭据',
  },
  overview: [
    {
      key: 'flow',
      name: '国内通用流量',
      scope: '国内通用流量',
      unit: 'MB',
      total: '5310.08',
      used: '225.89',
      remaining: '5084.20',
      unlimited: false,
      used_only: false,
      remaining_percent: '95.74',
      used_percent: '4.25',
      start_at: null,
      end_at: null,
      description: '',
      display: {
        remaining: { value: '4.97', unit: 'GB' },
        total: { value: '5.19', unit: 'GB' },
        used: { value: '225.89', unit: 'MB' },
      },
    },
    {
      key: 'voice',
      name: '国内通用通话',
      scope: '国内通用通话',
      unit: '分钟',
      total: '30',
      used: '0',
      remaining: '30',
      unlimited: false,
      used_only: false,
      remaining_percent: '100.00',
      used_percent: '0.00',
      start_at: null,
      end_at: null,
      description: '',
      display: {
        remaining: { value: '30', unit: '分钟' },
        total: { value: '30', unit: '分钟' },
        used: { value: '0', unit: '分钟' },
      },
    },
    {
      key: 'sms',
      name: '短信',
      scope: '',
      unit: '条',
      total: null,
      used: null,
      remaining: null,
      unlimited: false,
      remaining_percent: null,
      used_percent: null,
      display: {},
    },
  ],
  groups: [
    {
      key: 'flow',
      name: '国内通用流量',
      items: [
        {
          name: '统一营销流量月包-1GB',
          scope: '国内通用流量 / 不可共享',
          start_at: '2026-11-01 00:00:00',
          end_at: '2026-12-01 00:00:00',
          total: null,
          used: null,
          remaining: null,
          unit: '',
          unlimited: false,
          used_only: false,
          remaining_percent: null,
          used_percent: null,
          description: '',
          display: {},
          children: [
            {
              name: '国内2/3/4/5G流量',
              scope: '国内通用流量 / 不可共享',
              start_at: '2026-11-01 00:00:00',
              end_at: '2026-12-01 00:00:00',
              total: '190.08',
              used: '190.08',
              remaining: '0.00',
              unit: 'MB',
              unlimited: false,
              used_only: false,
              remaining_percent: '0.00',
              used_percent: '100.00',
              description: '',
              display: {
                remaining: { value: '0', unit: 'MB' },
                total: { value: '190.08', unit: 'MB' },
                used: { value: '190.08', unit: 'MB' },
              },
              children: [],
            },
          ],
        },
        {
          name: '促销活动每月赠送5GB国内通用流量（3个月）',
          scope: '国内通用流量 / 不可共享',
          start_at: '2026-11-16 00:00:00',
          end_at: '2027-01-16 00:00:00',
          total: null,
          used: null,
          remaining: null,
          unit: '',
          unlimited: false,
          used_only: false,
          remaining_percent: null,
          used_percent: null,
          description: '',
          display: {},
          children: [
            {
              name: '国内2/3/4/5G流量',
              scope: '国内通用流量 / 不可共享',
              start_at: '2026-11-16 00:00:00',
              end_at: '2027-01-16 00:00:00',
              total: '5120.00',
              used: '35.80',
              remaining: '5084.20',
              unit: 'MB',
              unlimited: false,
              used_only: false,
              remaining_percent: '99.30',
              used_percent: '0.69',
              description: '',
              display: {
                remaining: { value: '4.96', unit: 'GB' },
                total: { value: '5', unit: 'GB' },
                used: { value: '35.8', unit: 'MB' },
              },
              children: [],
            },
          ],
        },
      ],
    },
    {
      key: 'voice',
      name: '国内通用通话',
      items: [
        {
          name: '8元自由选套餐（30分钟）',
          scope: '国内通用通话 / 不可共享',
          start_at: '2026-07-16 00:00:00',
          end_at: '2037-01-01 00:00:00',
          total: null,
          used: null,
          remaining: null,
          unit: '',
          unlimited: false,
          used_only: false,
          remaining_percent: null,
          used_percent: null,
          description: '',
          display: {},
          children: [
            {
              name: '国内通话',
              scope: '国内通用通话 / 不可共享',
              start_at: '2026-07-16 00:00:00',
              end_at: '2037-01-01 00:00:00',
              total: '30',
              used: '0',
              remaining: '30',
              unit: '分钟',
              unlimited: false,
              used_only: false,
              remaining_percent: '100.00',
              used_percent: '0.00',
              description: '',
              display: {
                remaining: { value: '30', unit: '分钟' },
                total: { value: '30', unit: '分钟' },
                used: { value: '0', unit: '分钟' },
              },
              children: [],
            },
          ],
        },
      ],
    },
    {
      name: '套餐信息',
      items: [
        {
          name: '8元自由选套餐（30分钟）',
          scope: '套餐说明',
          start_at: null,
          end_at: null,
          total: null,
          used: null,
          remaining: null,
          unit: '',
          unlimited: false,
          used_only: false,
          remaining_percent: null,
          used_percent: null,
          description:
            '【套餐说明】1、套餐月租费8元并按月收费。2、套餐外资费标准：国内主叫0.25元/分钟。3、流量规则：封顶600元。',
          display: {},
          children: [
            {
              name: '通话',
              scope: '套餐包含（非实时余量）',
              total: '30.00',
              used: null,
              remaining: null,
              unit: '分钟',
              unlimited: false,
              used_only: false,
              remaining_percent: null,
              used_percent: null,
              description: '',
              display: { total: { value: '30', unit: '分钟' } },
              children: [],
            },
          ],
        },
      ],
    },
  ],
  notes: [],
  queried_at: '2026-11-27T14:22:36.068612+08:00',
  unavailable_queries: [
    {
      code: '213080',
      name: '国际及港澳台用量',
      message: '官方余量查询未完成（213080）',
    },
  ],
};

describe('UsageTab rendering optimization', () => {
  it('renders plan banner with split clauses, overview gauge cards, muted empty SMS card, full-width resource breakdown with exhausted state, and unit toggle', () => {
    const { container } = render(
      <WorkspaceProviders nonce="usage-render-nonce" motion={false}>
        <UsageTab
          selectedAccount={SAMPLE_USAGE.account}
          usage={SAMPLE_USAGE}
          loading={false}
          refreshingAccounts={false}
          errorMessage=""
          errorCode=""
        />
      </WorkspaceProviders>,
    );

    // Current plan banner is visible directly without a hidden popover trigger
    expect(screen.getByText('当前套餐')).toBeInTheDocument();
    expect(screen.getByText('通话 30分钟')).toBeInTheDocument();
    expect(screen.getByText('1、套餐月租费8元并按月收费。')).toBeInTheDocument();
    expect(screen.getByText('2、套餐外资费标准：国内主叫0.25元/分钟。')).toBeInTheDocument();
    expect(screen.getByText('3、流量规则：封顶600元。')).toBeInTheDocument();

    // Overview cards: quantified flow & voice use native <progress> rings; empty SMS shows clear copy instead of dashes
    expect(screen.getByText('4.97')).toBeInTheDocument();
    expect(screen.getByText('当前套餐未包含实时短信余量')).toBeInTheDocument();
    expect(screen.getByText('无套餐余量')).toBeInTheDocument();
    const rings = container.querySelectorAll('progress.ws-usage-ring');
    expect(rings).toHaveLength(2);
    expect(rings[0]).toHaveAttribute('aria-valuetext', '剩余 95%');
    expect(rings[1]).toHaveAttribute('aria-valuetext', '剩余 100%');

    // Resource breakdown cards are expanded immediately, strip 00:00:00 dates, highlight exhausted pack, and keep unavailable roaming quiet
    expect(screen.getByText('统一营销流量月包-1GB')).toBeInTheDocument();
    expect(screen.getByText('促销活动每月赠送5GB国内通用流量（3个月）')).toBeInTheDocument();
    expect(screen.getByText('已用尽')).toBeInTheDocument();
    expect(screen.getByText('1 项已用尽')).toBeInTheDocument();
    expect(screen.getByText('有效期 2026-11-01 ~ 2026-12-01')).toBeInTheDocument();
    expect(screen.getByText('有效期 2026-11-16 ~ 2027-01-16')).toBeInTheDocument();
    expect(screen.getByText('有效期 2026-07-16 ~ 2037-01-01')).toBeInTheDocument();
    expect(screen.queryByText(/213080/)).not.toBeInTheDocument();

    // Switching unit mode toggles GB <-> raw MB across overview and details
    fireEvent.click(screen.getByText('原始单位'));
    expect(screen.getAllByText('5084.20').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('5120.00')).toBeInTheDocument();
  });
});
