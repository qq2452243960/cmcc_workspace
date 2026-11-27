import { CopyOutlined, QrcodeOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Descriptions,
  Flex,
  Input,
  Row,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelPartnerQr,
  checkPartnerLogin,
  fetchPartnerLogins,
  importPartnerLogin,
  pollPartnerQr,
  startPartnerQr,
} from '../../api/checkin';
import type {
  CheckinAccountRow,
  PartnerLoginsResponse,
  PartnerQrStartResponse,
} from '../../api/checkin';
import { copyToClipboard } from '../../core/http';

const { Text } = Typography;

const STATE_MAP: Record<string, { label: string; color: string }> = {
  saved: { label: '已保存', color: 'success' },
  needs_update: { label: '需要更新', color: 'warning' },
  verification_required: { label: '需官方验证', color: 'error' },
};

function formatUnix(value?: number | null): string {
  if (!value) return '尚未检查';
  return new Date(value * 1000).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  });
}

export interface PartnersTabProps {
  active: boolean;
  account?: CheckinAccountRow;
  initialService?: string;
}

export function PartnersTab({ active, account, initialService }: PartnersTabProps) {
  const [model, setModel] = useState<PartnerLoginsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [qrFlow, setQrFlow] = useState<PartnerQrStartResponse | null>(null);
  const [qrStatus, setQrStatus] = useState('等待扫码确认');
  const [feedback, setFeedback] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  );
  const [importService, setImportService] = useState(initialService || 'baidu-map');
  const [importText, setImportText] = useState('');
  const [importOpen, setImportOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const flowRef = useRef<PartnerQrStartResponse | null>(null);
  const accountId = account?.id ?? '';
  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;
  const activeRef = useRef(active);
  activeRef.current = active;
  const mountedRef = useRef(true);
  const loadGenRef = useRef(0);
  const qrGenRef = useRef(0);
  const opGenRef = useRef(0);

  useEffect(() => {
    if (initialService) setImportService(initialService);
  }, [initialService]);

  const stopQr = useCallback(async () => {
    qrGenRef.current += 1;
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    const previous = flowRef.current;
    flowRef.current = null;
    if (mountedRef.current) {
      setQrFlow(null);
    }
    if (previous) {
      try {
        await cancelPartnerQr(previous.flow_id);
      } catch {
        // Server also expires abandoned QR sessions
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
      qrGenRef.current += 1;
      opGenRef.current += 1;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      const previous = flowRef.current;
      flowRef.current = null;
      if (previous) {
        void cancelPartnerQr(previous.flow_id).catch(() => {});
      }
    };
  }, []);

  const loadPartners = useCallback(async () => {
    if (!mountedRef.current || !activeRef.current) return;
    const targetId = accountIdRef.current;
    const gen = ++loadGenRef.current;
    if (!targetId) {
      setModel(null);
      setFeedback({ type: 'error', text: '请先选择共享账号。' });
      return;
    }
    try {
      const data = await fetchPartnerLogins(targetId);
      if (
        !mountedRef.current
        || !activeRef.current
        || loadGenRef.current !== gen
        || accountIdRef.current !== targetId
      ) {
        return;
      }
      setModel(data);
    } catch (error) {
      if (
        mountedRef.current
        && activeRef.current
        && loadGenRef.current === gen
        && accountIdRef.current === targetId
      ) {
        setFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '合作方登录态读取失败。',
        });
      }
    }
  }, []);

  useEffect(() => {
    loadGenRef.current += 1;
    opGenRef.current += 1;
    void stopQr();
    setModel(null);
    setBusy(false);
    setImportText('');
    setFeedback(null);
    if (active && accountId) {
      void loadPartners();
    }
    return () => {
      loadGenRef.current += 1;
      qrGenRef.current += 1;
      opGenRef.current += 1;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      const previous = flowRef.current;
      flowRef.current = null;
      if (previous) {
        void cancelPartnerQr(previous.flow_id).catch(() => {});
      }
    };
  }, [active, accountId, loadPartners, stopQr]);

  const handleUpdate = async (service: string, text?: string) => {
    if (busy || flowRef.current || !accountId || !activeRef.current) return;
    const targetId = accountId;
    const opGen = ++opGenRef.current;
    setBusy(true);
    setFeedback({
      type: 'info',
      text: text === undefined ? '正在核对官方身份和会话轮换…' : '正在验证新资料，验证通过后更新…',
    });
    try {
      const result =
        text === undefined
          ? await checkPartnerLogin(targetId, service)
          : await importPartnerLogin(targetId, service, text);
      if (
        !mountedRef.current
        || !activeRef.current
        || opGenRef.current !== opGen
        || accountIdRef.current !== targetId
      ) {
        return;
      }
      setModel(result);
      setImportText('');
      setFeedback({ type: 'success', text: '官方身份已验证，登录态已保存。' });
    } catch (error) {
      if (
        mountedRef.current
        && activeRef.current
        && opGenRef.current === opGen
        && accountIdRef.current === targetId
      ) {
        setFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '验证失败。',
        });
        void loadPartners();
      }
    } finally {
      if (mountedRef.current && opGenRef.current === opGen) {
        setBusy(false);
      }
    }
  };

  const pollQrLoop = useCallback(
    async (expected: PartnerQrStartResponse, gen: number) => {
      if (
        !mountedRef.current
        || !activeRef.current
        || qrGenRef.current !== gen
        || flowRef.current?.flow_id !== expected.flow_id
      ) {
        return;
      }
      try {
        const res = await pollPartnerQr(expected.flow_id);
        if (
          !mountedRef.current
          || !activeRef.current
          || qrGenRef.current !== gen
          || flowRef.current?.flow_id !== expected.flow_id
          || res.login_id !== accountIdRef.current
        ) {
          return;
        }
        setQrStatus(res.message || '等待官方确认…');
        if (res.state === 'complete') {
          flowRef.current = null;
          setQrFlow(null);
          if (res.status) setModel(res.status);
          setFeedback({ type: 'success', text: res.message || '扫码登录已保存。' });
          return;
        }
        if (res.state === 'expired' || res.state === 'closed') {
          await stopQr();
          if (mountedRef.current && activeRef.current) {
            setFeedback({
              type: 'info',
              text: res.message || '本次二维码已结束，请重新获取。',
            });
          }
          return;
        }
        pollTimerRef.current = window.setTimeout(() => void pollQrLoop(expected, gen), 1500);
      } catch (error) {
        if (
          mountedRef.current
          && activeRef.current
          && qrGenRef.current === gen
          && flowRef.current?.flow_id === expected.flow_id
        ) {
          await stopQr();
          if (mountedRef.current && activeRef.current) {
            setFeedback({
              type: 'error',
              text: error instanceof Error ? error.message : '扫码状态轮询失败。',
            });
          }
        }
      }
    },
    [stopQr],
  );

  const handleStartQr = async (service: string) => {
    if (busy || flowRef.current || !accountId || !activeRef.current) return;
    const targetId = accountId;
    const qrGen = ++qrGenRef.current;
    const opGen = ++opGenRef.current;
    setBusy(true);
    setFeedback({ type: 'info', text: '正在从官方服务获取登录二维码…' });
    try {
      const flow = await startPartnerQr(targetId, service);
      if (
        !mountedRef.current
        || !activeRef.current
        || qrGenRef.current !== qrGen
        || accountIdRef.current !== targetId
      ) {
        void cancelPartnerQr(flow.flow_id).catch(() => {});
        return;
      }
      flowRef.current = flow;
      setQrFlow(flow);
      setQrStatus(flow.message || '等待扫码确认');
      setFeedback({ type: 'info', text: '请用官方 APP 扫码，并在 APP 中确认此次登录。' });
      pollTimerRef.current = window.setTimeout(() => void pollQrLoop(flow, qrGen), 500);
    } catch (error) {
      if (
        mountedRef.current
        && activeRef.current
        && qrGenRef.current === qrGen
        && accountIdRef.current === targetId
      ) {
        setFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '获取二维码失败。',
        });
      }
    } finally {
      if (mountedRef.current && opGenRef.current === opGen) {
        setBusy(false);
      }
    }
  };

  const handleFileImport = async (file: File) => {
    if (file.size > 45000) {
      setFeedback({
        type: 'error',
        text: '请仅选择当前合作方的必要登录资料，文件不得超过 45 KB。',
      });
      return;
    }
    const targetId = accountIdRef.current;
    const text = await file.text();
    if (!mountedRef.current || !activeRef.current || accountIdRef.current !== targetId) return;
    setImportText(text);
    setFeedback({ type: 'info', text: '资料已读取，点击“验证并更新”后才会保存。' });
  };

  return (
    <Flex vertical gap={14}>
      <Text type="secondary" style={{ fontSize: 12 }}>
        先检查已有会话；失效后扫码确认或导入本人新资料，身份核对成功才替换。有效会话持续复用，后续任务无需连接手机。
      </Text>

      {feedback && <Alert type={feedback.type} showIcon title={feedback.text} />}

      <Row gutter={[12, 12]}>
        {(model?.services ?? []).map((service) => {
          const meta = STATE_MAP[service.state] ?? { label: service.state, color: 'default' };
          return (
            <Col key={service.service} xs={24} md={12}>
              <Card
                size="small"
                title={service.title}
                extra={
                  <Tag color={meta.color} variant="filled">
                    {meta.label}
                  </Tag>
                }
              >
                <Flex vertical gap={10}>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {service.message}
                  </Text>
                  <Descriptions size="small" column={1}>
                    <Descriptions.Item label="最近验证">
                      {formatUnix(service.checked_at)}
                    </Descriptions.Item>
                    <Descriptions.Item label="官方到期">
                      {service.expires_at ? formatUnix(service.expires_at) : '未提供明确期限'}
                    </Descriptions.Item>
                    <Descriptions.Item label="绑定账号">
                      {service.uid_hint || '验证后显示'}
                    </Descriptions.Item>
                  </Descriptions>
                  <Space wrap>
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      disabled={busy || qrFlow !== null}
                      onClick={() => void handleUpdate(service.service)}
                    >
                      检查并更新
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      icon={<QrcodeOutlined />}
                      disabled={busy || qrFlow !== null || !service.qr_available}
                      onClick={() => void handleStartQr(service.service)}
                    >
                      扫码更新
                    </Button>
                    <Button
                      size="small"
                      disabled={busy || qrFlow !== null}
                      onClick={() => {
                        setImportService(service.service);
                        setImportOpen(true);
                      }}
                    >
                      手动更新
                    </Button>
                  </Space>
                </Flex>
              </Card>
            </Col>
          );
        })}
      </Row>

      {qrFlow && (
        <Card
          size="small"
          title={qrFlow.service === 'taobao' ? '淘宝 / 菜鸟扫码更新' : '百度扫码更新'}
          extra={
            <Button
              size="small"
              onClick={() => {
                void stopQr();
                setFeedback({ type: 'info', text: '本次扫码已结束。' });
                void loadPartners();
              }}
            >
              结束本次扫码
            </Button>
          }
        >
          <Flex vertical align="center" gap={10}>
            <div style={{ padding: 10, background: '#ffffff', borderRadius: 8 }}>
              <img
                src={qrFlow.image}
                alt="官方扫码登录二维码"
                style={{ width: 180, height: 180, display: 'block' }}
              />
            </div>
            <Text>{qrStatus}</Text>
          </Flex>
        </Card>
      )}

      <Collapse
        size="small"
        activeKey={importOpen ? ['import'] : []}
        onChange={(keys) => setImportOpen(Array.isArray(keys) ? keys.includes('import') : Boolean(keys))}
        items={[
          {
            key: 'import',
            label: '手动更新登录资料',
            children: (
              <Flex vertical gap={10}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  支持当前合作方的 Cookie、Cookie JSON 或 Netscape 文件（≤ 45 KB）。首次配置百度地图 JSON 需包含本人 phone_info（cuid、sv）。
                </Text>
                <Select
                  size="small"
                  style={{ width: 200 }}
                  disabled={busy || qrFlow !== null}
                  value={importService}
                  onChange={setImportService}
                  options={[
                    { value: 'baidu-map', label: '百度地图' },
                    { value: 'taobao', label: '淘宝 / 菜鸟' },
                  ]}
                />
                <Input.TextArea
                  rows={4}
                  placeholder="粘贴当前合作方的 Cookie 或 JSON"
                  disabled={busy || qrFlow !== null}
                  value={importText}
                  onChange={(event) => setImportText(event.target.value)}
                />
                <Space wrap>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.txt"
                    style={{ display: 'none' }}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) void handleFileImport(file);
                    }}
                  />
                  <Button
                    size="small"
                    icon={<UploadOutlined />}
                    disabled={busy || qrFlow !== null}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    从文件读取
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    loading={busy}
                    disabled={!accountId || qrFlow !== null || !importText.trim()}
                    onClick={() => void handleUpdate(importService, importText)}
                  >
                    验证并更新
                  </Button>
                </Space>
              </Flex>
            ),
          },
        ]}
      />

      {model?.data_directory && (
        <Flex align="center" justify="space-between" wrap gap={8}>
          <Space size={6} wrap>
            <Text type="secondary" style={{ fontSize: 12 }}>
              统一账号数据目录：
            </Text>
            <Text code style={{ fontSize: 12 }}>
              {model.data_directory}
            </Text>
          </Space>
          <Button
            size="small"
            icon={<CopyOutlined />}
            onClick={() =>
              void copyToClipboard(model.data_directory!).then((ok) => {
                if (mountedRef.current) {
                  setFeedback({
                    type: ok ? 'success' : 'info',
                    text: ok ? '数据目录路径已复制。' : '请选中数据目录路径手动复制。',
                  });
                }
              })
            }
          >
            复制路径
          </Button>
        </Flex>
      )}
    </Flex>
  );
}
