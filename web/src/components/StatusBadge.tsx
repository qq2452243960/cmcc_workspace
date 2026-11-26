import { Tag } from 'antd';

export interface StatusMeta {
  label: string;
  color: string;
}

const LINGXI_STATE_MAP: Record<string, StatusMeta> = {
  waiting: { label: '待执行', color: 'processing' },
  preparing: { label: '校验账号', color: 'warning' },
  running: { label: '执行中', color: 'warning' },
  queued: { label: '排队中', color: 'warning' },
  receiving: { label: '接收回复', color: 'warning' },
  stopping: { label: '正在停止', color: 'warning' },
  completed: { label: '已完成', color: 'success' },
  success: { label: '已收到回复', color: 'success' },
  planned: { label: '待发送', color: 'default' },
  partial: { label: '部分完成', color: 'error' },
  failed: { label: '执行失败', color: 'error' },
  cancelled: { label: '已停止', color: 'default' },
  missed: { label: '已错过', color: 'error' },
  interrupted: { label: '已中断', color: 'error' },
};

const ACCOUNT_STATUS_MAP: Record<string, StatusMeta> = {
  active: { label: '正常', color: 'success' },
  restoring: { label: '恢复中', color: 'processing' },
  retry: { label: '待重连', color: 'warning' },
  login_required: { label: '需重新验证', color: 'error' },
  missing: { label: '账号已退出', color: 'error' },
};

export function TaskStateTag({ state }: { state: string }) {
  const meta = LINGXI_STATE_MAP[state] ?? { label: state, color: 'default' };
  return (
    <Tag color={meta.color} variant="filled" style={{ marginInlineEnd: 0 }}>
      {meta.label}
    </Tag>
  );
}

export function AccountStatusTag({ status }: { status: string }) {
  const meta = ACCOUNT_STATUS_MAP[status] ?? { label: status, color: 'default' };
  return (
    <Tag color={meta.color} variant="filled" style={{ marginInlineEnd: 0 }}>
      {meta.label}
    </Tag>
  );
}
