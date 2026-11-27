import { SettingOutlined } from '@ant-design/icons';
import { Button, Empty, Flex, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import type { RechargeCheckinState } from '../../api/recharge';
import type { AccountPublic } from '../../api/types';
import { DEFAULT_CHECKIN_SETTINGS, canSubmitCheckin } from './rechargeModel';

const { Text } = Typography;

export interface RechargeCheckinTabProps {
  loading: boolean;
  scopedLogins: AccountPublic[];
  checkin?: RechargeCheckinState | null;
  todayStr: string;
  signBusy: Set<string>;
  onOpenSettings: () => void;
  onRunCheckins: (targets: AccountPublic[], submit: boolean) => void;
  onOpenInvite: (login: AccountPublic) => void;
}

export function RechargeCheckinTab({
  loading,
  scopedLogins,
  checkin,
  todayStr,
  signBusy,
  onOpenSettings,
  onRunCheckins,
  onOpenInvite,
}: RechargeCheckinTabProps) {
  const checkinSettings = checkin?.settings ?? DEFAULT_CHECKIN_SETTINGS;

  const checkinColumns: TableColumnsType<AccountPublic> = [
    {
      title: '账号',
      key: 'account',
      width: 165,
      render: (_, login) => (
        <Flex vertical gap={2}>
          <Text strong>{login.name || login.phone_masked}</Text>
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {login.phone_masked}
          </Text>
        </Flex>
      ),
    },
    {
      title: '连续进度',
      key: 'streak',
      width: 195,
      render: (_, login) => {
        const rec = checkin?.records?.[login.id];
        const p = rec?.progress;
        const current = p?.date === todayStr;
        const sameMonth = p?.month === todayStr.slice(0, 7);
        const working = signBusy.has(login.id) || (checkin?.active ?? []).includes(login.id);
        const streak = sameMonth ? p?.streak ?? 0 : 0;
        const failedToday = rec?.state === 'failed' && rec.attempt_date === todayStr;
        return (
          <Flex vertical gap={4}>
            <Space size={6}>
              <Tag
                color={
                  failedToday
                    ? 'warning'
                    : p?.today_signed && current
                      ? 'success'
                      : 'processing'
                }
                variant="filled"
              >
                {working ? '处理中' : current ? p?.status : '今日待查询'}
              </Tag>
              <Text className="tabular-nums" style={{ fontSize: 12 }}>
                {streak} / 7 天
              </Text>
            </Space>
            <Flex
              gap={3}
              role="img"
              aria-label={`连续打卡 ${streak} / 7 天`}
              style={{ width: '100%' }}
            >
              {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                <span
                  key={day}
                  style={{
                    flex: 1,
                    height: 6,
                    borderRadius: 3,
                    background: day <= streak ? 'var(--ws-blue)' : 'var(--ws-line)',
                  }}
                />
              ))}
            </Flex>
          </Flex>
        );
      },
    },
    {
      title: '当日任务 / 奖励',
      key: 'task',
      render: (_, login) => {
        const rec = checkin?.records?.[login.id];
        const p = rec?.progress;
        const sameMonth = p?.month === todayStr.slice(0, 7);
        const prizeTag =
          sameMonth && p?.received ? (
            <Tag color="success" variant="filled">本月已领取</Tag>
          ) : sameMonth && p?.action === 'claim' ? (
            <Tag color="warning" variant="filled">待领取8折券</Tag>
          ) : sameMonth && p?.rd_status === 5 ? (
            <Tag variant="filled">本月已抢光</Tag>
          ) : (
            <Tag variant="filled">待满7天</Tag>
          );
        return (
          <Flex vertical gap={4}>
            <Space size={6} wrap>
              <Text style={{ fontSize: 12 }}>{sameMonth ? p?.task || '—' : '待查询'}</Text>
              {prizeTag}
            </Space>
            {p?.broken && sameMonth && (
              <Text type="warning" style={{ fontSize: 11 }}>
                已断签，重新从第 1 天累计
              </Text>
            )}
            <Text type="secondary" style={{ fontSize: 12 }}>
              {rec?.state === 'failed' && rec.attempt_date === todayStr
                ? rec.message
                : p?.message || rec?.message || '今日尚未查询'}
            </Text>
          </Flex>
        );
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 215,
      render: (_, login) => {
        const rec = checkin?.records?.[login.id];
        const p = rec?.progress;
        const current = p?.date === todayStr;
        const working = signBusy.has(login.id) || (checkin?.active ?? []).includes(login.id);
        const submittable = canSubmitCheckin(rec, todayStr);
        return (
          <Space size={4} wrap>
            <Button
              size="small"
              loading={working}
              disabled={login.status !== 'active'}
              onClick={() => void onRunCheckins([login], false)}
            >
              查询进度
            </Button>
            {submittable && (
              <Button
                size="small"
                type="primary"
                disabled={working || login.status !== 'active'}
                onClick={() => void onRunCheckins([login], true)}
              >
                {current && p?.action === 'claim' ? '领取8折券' : '立即签到'}
              </Button>
            )}
            {current && p?.action === 'manual' && p.task_id === 'yqyh' && (
              <Button
                size="small"
                disabled={working || login.status !== 'active'}
                onClick={() => void onOpenInvite(login)}
              >
                邀请链接
              </Button>
            )}
          </Space>
        );
      },
    },
  ];

  return (
    <Flex vertical gap={12}>
      <Flex align="center" justify="space-between" wrap gap={8}>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {checkinSettings.enabled
            ? `每日 ${checkinSettings.time} 起自动打卡 · 全部有效账号`
            : '自动打卡已关闭'}
        </Text>
        <Space wrap>
          <Button size="small" icon={<SettingOutlined />} onClick={onOpenSettings}>
            打卡设置
          </Button>
          <Button size="small" onClick={() => void onRunCheckins(scopedLogins, false)}>
            查询范围进度
          </Button>
          <Button
            size="small"
            type="primary"
            disabled={
              signBusy.size > 0
              || !scopedLogins.some(
                (l) =>
                  l.status === 'active'
                  && canSubmitCheckin(checkin?.records?.[l.id], todayStr),
              )
            }
            onClick={() => void onRunCheckins(scopedLogins, true)}
          >
            一键签到 / 领券
          </Button>
        </Space>
      </Flex>

      <Table
        rowKey="id"
        size="small"
        tableLayout="fixed"
        loading={loading}
        columns={checkinColumns}
        dataSource={scopedLogins}
        pagination={false}
        scroll={{ x: 780 }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="登录共享账号后自动加入每日连续打卡。"
            />
          ),
        }}
      />
    </Flex>
  );
}
