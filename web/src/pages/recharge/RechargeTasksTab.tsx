import { HistoryOutlined, SearchOutlined, StopOutlined } from '@ant-design/icons';
import { Button, Empty, Flex, Input, Progress, Segmented, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { formatBeijingTime } from '../../core/format';
import { filterTaskRows } from './rechargeModel';
import type { TaskTableRow } from './rechargeModel';

const { Text } = Typography;

export interface RechargeTasksTabProps {
  loading: boolean;
  mutation: boolean;
  selectedLogin: string;
  selectionResetKey: number;
  rows: TaskTableRow[];
  onOpenDetail: (accountId: string) => void;
  onRequestStop: (ids: string[]) => void;
  onVisibleCountChange: (count: number) => void;
}

export function RechargeTasksTab({
  loading,
  mutation,
  selectedLogin,
  selectionResetKey,
  rows,
  onOpenDetail,
  onRequestStop,
  onVisibleCountChange,
}: RechargeTasksTabProps) {
  const [taskFilter, setTaskFilter] = useState('all');
  const [taskSearch, setTaskSearch] = useState('');
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);

  useEffect(() => {
    setSelectedTaskIds((prev) => (prev.length === 0 ? prev : []));
  }, [selectedLogin, selectionResetKey]);

  const filteredRows = useMemo(
    () => filterTaskRows(rows, taskFilter, taskSearch),
    [rows, taskFilter, taskSearch],
  );

  useEffect(() => {
    onVisibleCountChange(filteredRows.length);
  }, [filteredRows.length, onVisibleCountChange]);

  const taskColumns: TableColumnsType<TaskTableRow> = [
    {
      title: '账号',
      key: 'account',
      width: 160,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <Text strong>{row.login.name || row.login.phone_masked}</Text>
          <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
            {row.login.phone_masked}
          </Text>
        </Flex>
      ),
    },
    {
      title: '状态',
      key: 'status',
      width: 130,
      render: (_, row) => (
        <Tag
          color={
            row.group === 'attention'
              ? 'warning'
              : row.group === 'running'
                ? 'processing'
                : row.skipped
                  ? 'default'
                  : 'success'
          }
          variant="filled"
        >
          {row.statusLabel}
        </Tag>
      ),
    },
    {
      title: '下次执行',
      key: 'plan',
      width: 170,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <Text className="tabular-nums" style={{ fontSize: 12 }}>
            {formatBeijingTime(row.job.next_run_at || row.job.run_at, 'dateTimeSeconds')}
          </Text>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {row.skipped ? '下周自动恢复' : '每周三自动执行'}
          </Text>
        </Flex>
      ),
    },
    {
      title: '提交进度',
      key: 'progress',
      width: 165,
      render: (_, row) => {
        const subs = row.job.submissions ?? 0;
        const max = Math.max(1, row.job.max_attempts || 1);
        return (
          <Flex vertical gap={2}>
            <Text className="tabular-nums" style={{ fontSize: 12 }}>
              {subs} / {row.job.max_attempts} 次 · 检查 {row.job.attempts ?? 0} 轮
            </Text>
            <Progress
              percent={Math.min(100, Math.round((subs / max) * 100))}
              size="small"
              showInfo={false}
            />
          </Flex>
        );
      },
    },
    {
      title: '结果',
      key: 'result',
      render: (_, row) => (
        <Flex vertical gap={2}>
          <Text style={{ fontSize: 12 }}>{row.job.message || '等待周三自动执行'}</Text>
          <Text type="secondary" style={{ fontSize: 11 }} className="tabular-nums">
            更新 {formatBeijingTime(row.job.updated_at, 'dateTimeSeconds')}
          </Text>
        </Flex>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 165,
      render: (_, row) => (
        <Space size={4} wrap>
          <Button
            size="small"
            icon={<HistoryOutlined />}
            onClick={() => onOpenDetail(row.id)}
          >
            记录
          </Button>
          {row.stoppable && (
            <Button
              size="small"
              danger
              disabled={mutation}
              onClick={() => onRequestStop([row.id])}
            >
              停止本周
            </Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <Flex vertical gap={12}>
      <Flex align="center" justify="space-between" wrap gap={8}>
        <Space wrap>
          <Segmented
            size="small"
            value={taskFilter}
            onChange={(v) => {
              setTaskFilter(String(v));
              setSelectedTaskIds([]);
            }}
            options={[
              { value: 'all', label: '全部' },
              { value: 'running', label: '进行中' },
              { value: 'waiting', label: '待执行' },
              { value: 'ended', label: '已结束' },
              { value: 'attention', label: '需关注' },
            ]}
          />
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索账号或结果"
            style={{ width: 180 }}
            value={taskSearch}
            onChange={(event) => {
              setTaskSearch(event.target.value);
              setSelectedTaskIds([]);
            }}
          />
        </Space>
        <Button
          size="small"
          danger
          icon={<StopOutlined />}
          disabled={mutation || selectedTaskIds.length === 0}
          onClick={() => onRequestStop(selectedTaskIds)}
        >
          停止本周所选 ({selectedTaskIds.length})
        </Button>
      </Flex>

      <Table
        rowKey="id"
        size="small"
        tableLayout="fixed"
        loading={loading}
        columns={taskColumns}
        dataSource={filteredRows}
        pagination={false}
        scroll={{ x: 900 }}
        rowSelection={{
          selectedRowKeys: selectedTaskIds,
          onChange: (keys) => setSelectedTaskIds(keys.map(String)),
          getCheckboxProps: (row) => ({ disabled: !row.stoppable || mutation }),
        }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="暂无周三领取任务记录。"
            />
          ),
        }}
      />
    </Flex>
  );
}
