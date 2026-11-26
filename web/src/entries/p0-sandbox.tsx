import { Alert, App, Button, Card, Drawer, Flex, Modal, Select, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getCspNonce } from '../core/meta';
import { WorkspaceProviders } from '../core/providers';
import { ThemeSegmented } from '../shell/ThemeSegmented';

const { Title, Text } = Typography;

interface SandboxRow {
  id: string;
  account: string;
  amount: string;
  status: 'ready' | 'pending' | 'error';
  scheduledAt: string;
}

const SAMPLE_ROWS: SandboxRow[] = [
  { id: '1', account: '测试账号 A (138****0001)', amount: '¥30.00', status: 'ready', scheduledAt: '2026-11-27 08:00:00' },
  { id: '2', account: '测试账号 B (138****0002)', amount: '¥128.50', status: 'pending', scheduledAt: '2026-11-27 09:30:00' },
  { id: '3', account: '测试账号 C (138****0003)', amount: '¥5.00', status: 'error', scheduledAt: '2026-11-27 10:00:00' },
];

export function P0SandboxApp() {
  const { message } = App.useApp();
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedFilter, setSelectedFilter] = useState<string>('all');
  const [violations, setViolations] = useState<string[]>([]);
  const nonce = getCspNonce();

  useEffect(() => {
    const onViolation = (event: SecurityPolicyViolationEvent) => {
      setViolations((prev) => [
        ...prev,
        `${event.violatedDirective}: ${event.blockedURI || 'inline'}`,
      ]);
    };
    window.addEventListener('securitypolicyviolation', onViolation);
    return () => window.removeEventListener('securitypolicyviolation', onViolation);
  }, []);

  const rows =
    selectedFilter === 'all'
      ? SAMPLE_ROWS
      : SAMPLE_ROWS.filter((row) => row.status === selectedFilter);

  const columns: ColumnsType<SandboxRow> = [
    { title: '账号', dataIndex: 'account', key: 'account' },
    {
      title: '金额',
      dataIndex: 'amount',
      key: 'amount',
      align: 'right',
      render: (value: string) => <Text className="tabular-nums">{value}</Text>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (status: SandboxRow['status']) => (
        <Tag
          color={status === 'ready' ? 'success' : status === 'pending' ? 'processing' : 'error'}
          variant="filled"
        >
          {status === 'ready' ? '正常' : status === 'pending' ? '待执行' : '需处理'}
        </Tag>
      ),
    },
    {
      title: '预约时间',
      dataIndex: 'scheduledAt',
      key: 'scheduledAt',
      render: (value: string) => <Text className="tabular-nums">{value}</Text>,
    },
  ];

  return (
    <div className="ws-page-container">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={3} style={{ margin: 0 }}>
              P0 前端基线与 CSP 验证沙盒
            </Title>
            <Text type="secondary">
              验证 Ant Design 6 弹层滚动锁、Select、Tooltip、Message、亮暗切换与请求级 CSP Nonce。
            </Text>
          </div>
          <Space>
            <ThemeSegmented block={false} size="middle" />
            <Tag color={violations.length === 0 ? 'success' : 'error'} className="tabular-nums">
              CSP 拦截：{violations.length}
            </Tag>
            <Tag color={nonce ? 'processing' : 'warning'}>
              Nonce：{nonce ? '已注入' : '未检测到'}
            </Tag>
          </Space>
        </Flex>

        {violations.length > 0 && (
          <Alert
            type="error"
            showIcon
            title="检测到 CSP 策略拦截"
            description={violations.join('；')}
          />
        )}

        <Card size="small">
          <Flex align="center" justify="space-between" wrap gap={12}>
            <Space wrap>
              <Select
                aria-label="筛选状态"
                style={{ width: 160 }}
                value={selectedFilter}
                onChange={setSelectedFilter}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'ready', label: '正常' },
                  { value: 'pending', label: '待执行' },
                  { value: 'error', label: '需处理' },
                ]}
              />
              <Tooltip title="Tooltip 弹层定位与样式校验">
                <Button onClick={() => setModalOpen(true)}>打开 Modal（滚动锁）</Button>
              </Tooltip>
              <Button onClick={() => setDrawerOpen(true)}>打开 Drawer（滚动锁）</Button>
              <Button
                type="primary"
                onClick={() => message.success('Ant Design 6 App.useApp().message 正常显示')}
              >
                触发 Message 提示
              </Button>
            </Space>
          </Flex>
        </Card>

        <Card size="small" styles={{ body: { padding: 0 } }}>
          <Table<SandboxRow>
            size="small"
            rowKey="id"
            columns={columns}
            dataSource={rows}
            pagination={false}
          />
        </Card>

        <Modal
          title="Modal 滚动锁与焦点验证"
          open={modalOpen}
          onCancel={() => setModalOpen(false)}
          onOk={() => {
            message.info('已确认关闭 Modal');
            setModalOpen(false);
          }}
          destroyOnHidden
          focusable={{ trap: true, focusTriggerAfterClose: true }}
        >
          <Text>此弹窗用于验证 @rc-component/util 动态滚动锁样式在严格 CSP 下的表现。</Text>
        </Modal>

        <Drawer
          title="Drawer 详情抽屉验证"
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          destroyOnHidden
          focusable={{ trap: true, focusTriggerAfterClose: true }}
        >
          <Text>抽屉打开后检查控制台零 CSP 报错且深浅色变量实时同步。</Text>
        </Drawer>
      </Flex>
    </div>
  );
}

const mount = document.getElementById('workspace-root');
if (mount) {
  createRoot(mount).render(
    <StrictMode>
      <WorkspaceProviders>
        <P0SandboxApp />
      </WorkspaceProviders>
    </StrictMode>,
  );
}
