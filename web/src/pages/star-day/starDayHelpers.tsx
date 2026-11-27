import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Flex, InputNumber, Space, Tag, Typography } from 'antd';
import type { StarDayStatusResponse } from '../../api/starDay';

const { Text } = Typography;

export const DEFAULT_OFFSETS = [-50, 0, 50, 100, 150];

export function formatClockSummary(clock?: StarDayStatusResponse['calibration']): string {
  if (clock?.state === 'ready') {
    return `已校时 · 服务器偏差 ${clock.offset_ms > 0 ? '+' : ''}${clock.offset_ms.toFixed(1)} ms (±${clock.uncertainty_ms} ms)`;
  }
  if (clock?.state === 'running') {
    return '正在统一校准，所有账号共用同一结果…';
  }
  if (clock?.state === 'failed') {
    return `校准未完成：${clock.message || ''}`;
  }
  return '预约执行前自动统一校准，所有账号共用';
}

export const LABELS: Record<string, string> = {
  signed: '今日已签到',
  pending: '待签到',
  unknown: '待查询',
  ineligible: '不符合资格',
  ready: '已更新',
  running: '执行中',
  preparing: '准备中',
  waiting: '待执行',
  monthly_completed: '本月已完成',
  auth_failed: '活动认证待恢复',
  rate_limited: '请求受限',
  completed: '已完成',
  finished: '已结束',
  success: '领取成功',
  already_claimed: '本月已领取',
  failed: '未完成',
  skipped: '已跳过',
  stopped: '已停止',
  missed: '已错过',
  interrupted: '已中断',
  login_required: '需重新登录',
};

export function renderStarTag(state?: string, custom?: string) {
  const key = state || 'unknown';
  const color = ['signed', 'monthly_completed', 'completed', 'success', 'already_claimed'].includes(key)
    ? 'success'
    : ['pending', 'waiting', 'running', 'preparing'].includes(key)
      ? 'processing'
      : ['failed'].includes(key)
        ? 'error'
        : ['auth_failed', 'rate_limited', 'login_required', 'ineligible', 'unknown'].includes(key)
          ? 'warning'
          : 'default';
  return (
    <Tag color={color} variant="filled" style={{ marginInlineEnd: 0 }}>
      {custom ?? LABELS[key] ?? key}
    </Tag>
  );
}

export function OffsetsEditor({
  values,
  onChange,
  disabled,
}: {
  values: number[];
  onChange: (next: number[]) => void;
  disabled?: boolean;
}) {
  return (
    <Flex vertical gap={8}>
      <Flex align="center" justify="space-between">
        <Text strong>多轮发起偏移（毫秒，相对 10:00:00）</Text>
        <Button
          size="small"
          icon={<PlusOutlined />}
          disabled={disabled || values.length >= 20}
          onClick={() => {
            const last = values[values.length - 1] ?? 0;
            onChange([...values, Math.min(2000, last + 50)]);
          }}
        >
          增加一轮
        </Button>
      </Flex>
      <Flex gap={8} wrap>
        {values.map((val, idx) => (
          <Space.Compact key={idx} size="small">
            <InputNumber
              min={-2000}
              max={2000}
              precision={0}
              style={{ width: 94 }}
              disabled={disabled}
              aria-label={`第 ${idx + 1} 轮偏移（毫秒）`}
              value={val}
              onChange={(next) => {
                if (typeof next !== 'number') return;
                const copy = [...values];
                copy[idx] = next;
                onChange(copy);
              }}
            />
            <Button
              danger
              icon={<DeleteOutlined />}
              aria-label={`删除第 ${idx + 1} 轮`}
              disabled={disabled || values.length <= 1}
              onClick={() => onChange(values.filter((_, i) => i !== idx))}
            />
          </Space.Compact>
        ))}
      </Flex>
      <Text type="secondary" style={{ fontSize: 12 }}>
        相对基准时间：{values.map((v) => `${v} 毫秒`).join('、')}。负数提前，正数延后；所有轮次共用一次校准。
      </Text>
    </Flex>
  );
}
