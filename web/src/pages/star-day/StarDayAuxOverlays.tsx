import {
  Alert,
  Card,
  Collapse,
  Drawer,
  Empty,
  Flex,
  Input,
  Modal,
  Switch,
  Typography,
} from 'antd';
import { useEffect, useRef, useState } from 'react';
import { saveStarDaySettings } from '../../api/starDay';
import type { StarDayHistoryEntry, StarDayStatusResponse } from '../../api/starDay';
import { formatBeijingTime } from '../../core/format';

const { Text } = Typography;

export interface StarDayRecordsData {
  title: string;
  items: StarDayHistoryEntry[];
}

export interface StarDaySettingsModalProps {
  initialSettings: StarDayStatusResponse['settings'] | null;
  working: boolean;
  runLocked: (action: () => Promise<void>) => Promise<void>;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onRefresh: () => Promise<void>;
}

export function StarDaySettingsModal({
  initialSettings,
  working,
  runLocked,
  onClose,
  onSuccess,
  onRefresh,
}: StarDaySettingsModalProps) {
  const [signinEnabled, setSigninEnabled] = useState(true);
  const [signinTime, setSigninTime] = useState('00:01');
  const [prepareTime, setPrepareTime] = useState('09:30');
  const [error, setError] = useState('');
  const mountedRef = useRef(true);

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  useEffect(() => {
    if (!initialSettings) return;
    setSigninEnabled(initialSettings.signin_enabled);
    setSigninTime(initialSettings.signin_time || '00:01');
    setPrepareTime(initialSettings.session_prepare_time || '09:30');
    setError('');
  }, [initialSettings]);

  const handleSave = () =>
    runLocked(async () => {
      setError('');
      try {
        const res = await saveStarDaySettings({
          signin_enabled: signinEnabled,
          signin_time: signinTime,
          session_prepare_time: prepareTime,
        });
        onClose();
        onSuccess(res.message);
        await onRefresh();
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : '保存失败。');
        }
      }
    });

  return (
    <Modal
      open={initialSettings !== null}
      title="星动日自动设置"
      okText="保存设置"
      cancelText="取消"
      confirmLoading={working}
      onOk={() => void handleSave()}
      onCancel={() => {
        if (!working) onClose();
      }}
    >
      <Flex vertical gap={12}>
        <Flex align="center" justify="space-between">
          <Text strong>开启每日自动签到</Text>
          <Switch checked={signinEnabled} onChange={setSigninEnabled} />
        </Flex>
        <div>
          <Text style={{ display: 'block', marginBottom: 4 }}>自动签到开始时间（北京时间）</Text>
          <Input
            type="time"
            value={signinTime}
            onChange={(event) => setSigninTime(event.target.value)}
          />
        </div>
        <div>
          <Text style={{ display: 'block', marginBottom: 4 }}>
            每日凭据准备时间（08:00 — 10:00，默认 09:30）
          </Text>
          <Input
            type="time"
            min="08:00"
            max="10:00"
            value={prepareTime}
            onChange={(event) => setPrepareTime(event.target.value)}
          />
        </div>
        {error && <Alert type="error" showIcon title={error} />}
      </Flex>
    </Modal>
  );
}

export interface StarDayRecordsDrawerProps {
  records: StarDayRecordsData | null;
  onClose: () => void;
}

export function StarDayRecordsDrawer({ records, onClose }: StarDayRecordsDrawerProps) {
  return (
    <Drawer
      open={records !== null}
      title={records?.title || '执行记录'}
      size={560}
      onClose={onClose}
      destroyOnHidden
    >
      {!records || records.items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无执行记录。" />
      ) : (
        <Flex vertical gap={10}>
          {records.items.map((item, idx) => (
            <Card key={idx} size="small" title={formatBeijingTime(item.time, 'locale')}>
              <Flex vertical gap={6}>
                <Text>
                  {item.account_name ? `${item.account_name} · ` : ''}
                  {item.message || '暂无结果'}
                </Text>
                {item.attempts && item.attempts.length > 0 && (
                  <Collapse
                    size="small"
                    items={[
                      {
                        key: 'attempts',
                        label: `查看 ${item.attempts.length} 次请求记录`,
                        children: (
                          <ol style={{ margin: 0, paddingInlineStart: 18, fontSize: 12 }}>
                            {item.attempts.map((a, aIdx) => (
                              <li key={aIdx}>
                                第 {a.index} 轮（{a.planned_offset_ms ?? 0} 毫秒） ·{' '}
                                {formatBeijingTime(a.sent_at, 'locale')} · {a.message}
                              </li>
                            ))}
                          </ol>
                        ),
                      },
                    ]}
                  />
                )}
              </Flex>
            </Card>
          ))}
        </Flex>
      )}
    </Drawer>
  );
}
