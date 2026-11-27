import { CopyOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Input, Modal, Space, Switch, Typography } from 'antd';
import { useEffect, useState } from 'react';
import type { InviteModalState } from './rechargeModel';

const { Text } = Typography;

export interface RechargeModalsProps {
  mutation: boolean;
  stopIds: string[] | null;
  stopError: string;
  onConfirmStop: () => void;
  onCloseStop: () => void;
  checkinSettingsOpen: boolean;
  checkinSettings: { enabled: boolean; time: string };
  checkinConfigError: string;
  onSaveCheckinSettings: (payload: { enabled: boolean; time: string }) => void;
  onCloseCheckinSettings: () => void;
  inviteModal: InviteModalState | null;
  onCloseInvite: () => void;
  onCopyInviteText: (kind: 'url' | 'command') => void;
}

export function RechargeModals({
  mutation,
  stopIds,
  stopError,
  onConfirmStop,
  onCloseStop,
  checkinSettingsOpen,
  checkinSettings,
  checkinConfigError,
  onSaveCheckinSettings,
  onCloseCheckinSettings,
  inviteModal,
  onCloseInvite,
  onCopyInviteText,
}: RechargeModalsProps) {
  const [checkinEnabled, setCheckinEnabled] = useState(checkinSettings.enabled);
  const [checkinTime, setCheckinTime] = useState(checkinSettings.time || '00:01');

  useEffect(() => {
    if (!checkinSettingsOpen) return;
    setCheckinEnabled(checkinSettings.enabled);
    setCheckinTime(checkinSettings.time || '00:01');
  }, [checkinSettingsOpen, checkinSettings.enabled, checkinSettings.time]);

  return (
    <>
      <Modal
        open={stopIds !== null}
        title="停止本周领取任务"
        okText="确认停止本周"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: mutation }}
        onOk={() => void onConfirmStop()}
        onCancel={onCloseStop}
      >
        <Flex vertical gap={10}>
          <Text>
            确定停止所选 {stopIds?.length ?? 0} 个账号本周的自动领取任务？下周三会自动恢复参与。
          </Text>
          {stopError && <Alert type="error" showIcon title={stopError} />}
        </Flex>
      </Modal>

      <Modal
        open={checkinSettingsOpen}
        title="连续打卡自动设置"
        okText="保存设置"
        cancelText="取消"
        confirmLoading={mutation}
        onOk={() => void onSaveCheckinSettings({ enabled: checkinEnabled, time: checkinTime })}
        onCancel={onCloseCheckinSettings}
      >
        <Flex vertical gap={12}>
          <Flex align="center" justify="space-between">
            <Text strong>开启每日自动连续打卡</Text>
            <Switch checked={checkinEnabled} onChange={setCheckinEnabled} />
          </Flex>
          <div>
            <Text style={{ display: 'block', marginBottom: 4 }}>每日开始时间（北京时间）</Text>
            <Input
              type="time"
              value={checkinTime}
              onChange={(event) => setCheckinTime(event.target.value)}
            />
          </div>
          {checkinConfigError && <Alert type="error" showIcon title={checkinConfigError} />}
        </Flex>
      </Modal>

      <Modal
        open={inviteModal !== null}
        title={`好友助力邀请 · ${inviteModal?.account.phone_masked ?? ''}`}
        footer={<Button onClick={onCloseInvite}>关闭</Button>}
        onCancel={onCloseInvite}
      >
        {inviteModal && (
          <Flex vertical gap={12}>
            <Alert type="info" showIcon title={inviteModal.message} />
            {!inviteModal.loading && inviteModal.url && (
              <>
                <div>
                  <Text strong style={{ display: 'block', marginBottom: 4 }}>
                    邀请链接
                  </Text>
                  <Space.Compact style={{ width: '100%' }}>
                    <Input readOnly value={inviteModal.url} />
                    <Button
                      icon={<CopyOutlined />}
                      onClick={() => onCopyInviteText('url')}
                    >
                      复制
                    </Button>
                  </Space.Compact>
                </div>
                <div>
                  <Text strong style={{ display: 'block', marginBottom: 4 }}>
                    邀请口令
                  </Text>
                  {inviteModal.command ? (
                    <Space.Compact style={{ width: '100%' }}>
                      <Input readOnly value={inviteModal.command} />
                      <Button
                        icon={<CopyOutlined />}
                        onClick={() => onCopyInviteText('command')}
                      >
                        复制
                      </Button>
                    </Space.Compact>
                  ) : (
                    <Text type="secondary">{inviteModal.commandError}</Text>
                  )}
                </div>
                {inviteModal.copyStatus && <Text type="success">{inviteModal.copyStatus}</Text>}
              </>
            )}
          </Flex>
        )}
      </Modal>
    </>
  );
}
