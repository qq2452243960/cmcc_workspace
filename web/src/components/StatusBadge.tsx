import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  MinusCircleOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { Tag } from 'antd';
import type { ReactNode } from 'react';

export interface StatusMeta {
  label: string;
  color: string;
  icon: ReactNode;
}

const LINGXI_STATE_MAP: Record<string, StatusMeta> = {
  waiting: { label: '待执行', color: 'processing', icon: <ClockCircleOutlined /> },
  preparing: { label: '校验账号', color: 'warning', icon: <SyncOutlined /> },
  running: { label: '执行中', color: 'warning', icon: <SyncOutlined /> },
  queued: { label: '排队中', color: 'warning', icon: <ClockCircleOutlined /> },
  receiving: { label: '接收回复', color: 'warning', icon: <SyncOutlined /> },
  stopping: { label: '正在停止', color: 'warning', icon: <MinusCircleOutlined /> },
  completed: { label: '已完成', color: 'success', icon: <CheckCircleOutlined /> },
  success: { label: '已收到回复', color: 'success', icon: <CheckCircleOutlined /> },
  planned: { label: '待发送', color: 'default', icon: <ClockCircleOutlined /> },
  partial: { label: '部分完成', color: 'error', icon: <ExclamationCircleOutlined /> },
  failed: { label: '执行失败', color: 'error', icon: <ExclamationCircleOutlined /> },
  cancelled: { label: '已停止', color: 'default', icon: <MinusCircleOutlined /> },
  missed: { label: '已错过', color: 'error', icon: <ExclamationCircleOutlined /> },
  interrupted: { label: '已中断', color: 'error', icon: <ExclamationCircleOutlined /> },
};

const ACCOUNT_STATUS_MAP: Record<string, StatusMeta> = {
  active: { label: '正常', color: 'success', icon: <CheckCircleOutlined /> },
  restoring: { label: '恢复中', color: 'processing', icon: <SyncOutlined /> },
  retry: { label: '待重连', color: 'warning', icon: <ClockCircleOutlined /> },
  login_required: { label: '需重新验证', color: 'error', icon: <ExclamationCircleOutlined /> },
  missing: { label: '账号已退出', color: 'error', icon: <MinusCircleOutlined /> },
};

export function TaskStateTag({ state }: { state: string }) {
  const meta = LINGXI_STATE_MAP[state] ?? {
    label: state,
    color: 'default',
    icon: <MinusCircleOutlined />,
  };
  return (
    <Tag color={meta.color} variant="filled" icon={meta.icon} className="ws-nowrap" style={{ marginInlineEnd: 0 }}>
      {meta.label}
    </Tag>
  );
}

export function AccountStatusTag({ status }: { status: string }) {
  const meta = ACCOUNT_STATUS_MAP[status] ?? {
    label: status,
    color: 'default',
    icon: <MinusCircleOutlined />,
  };
  return (
    <Tag color={meta.color} variant="filled" icon={meta.icon} className="ws-nowrap" style={{ marginInlineEnd: 0 }}>
      {meta.label}
    </Tag>
  );
}
