import {
  ClockCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Alert, Button, Card, Flex, Space, Tabs, Typography } from 'antd';
import { useCallback, useState } from 'react';
import { calibrateStarDay, triggerStarDaySignin } from '../../api/starDay';
import type {
  StarDayAccount,
  StarDayHistoryEntry,
  StarDayProduct,
  StarDayStatusResponse,
} from '../../api/starDay';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import { StarDayAccountsTab } from './StarDayAccountsTab';
import { StarDayRecordsDrawer, StarDaySettingsModal } from './StarDayAuxOverlays';
import type { StarDayRecordsData } from './StarDayAuxOverlays';
import { StarDayBenefitsTab } from './StarDayBenefitsTab';
import { StarDayClaimModal } from './StarDayClaimModal';
import type { ClaimModalRequest } from './StarDayClaimModal';
import { StarDayGiftModal, prepareGiftModalTarget } from './StarDayGiftModal';
import type { GiftModalTarget } from './StarDayGiftModal';
import { StarDaySmsModal } from './StarDaySmsModal';
import { formatClockSummary } from './starDayHelpers';
import { useStarDayData } from './useStarDayData';

const { Text, Title } = Typography;

export function StarDayPage() {
  const {
    model,
    setModel,
    loading,
    working,
    feedback,
    setFeedback,
    refresh,
    mutate,
    runLocked,
  } = useStarDayData();

  const [activeTab, setActiveTab] = useState('accounts');
  const [recordsDrawer, setRecordsDrawer] = useState<StarDayRecordsData | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<StarDayStatusResponse['settings'] | null>(null);
  const [claimRequest, setClaimRequest] = useState<ClaimModalRequest | null>(null);
  const [giftTarget, setGiftTarget] = useState<GiftModalTarget | null>(null);
  const [smsAccount, setSmsAccount] = useState<StarDayAccount | null>(null);

  const handleRefreshLocal = useCallback(() => refresh(false), [refresh]);
  const handleSuccess = useCallback(
    (text: string) => setFeedback({ type: 'success', text }),
    [setFeedback],
  );
  const handleOpenRecords = useCallback(
    (title: string, items: StarDayHistoryEntry[]) => setRecordsDrawer({ title, items }),
    [],
  );
  const handleProductsLoaded = useCallback(
    (products: StarDayProduct[]) =>
      setModel((prev) => (prev ? { ...prev, products } : prev)),
    [setModel],
  );

  const openClaimModal = useCallback(
    (claimNow: boolean, product: StarDayProduct | null = null, loginId: string | null = null) => {
      setClaimRequest({
        claimNow,
        product,
        loginId,
        snapshotAccounts: model?.accounts ?? [],
        snapshotProducts: model?.products ?? [],
      });
    },
    [model],
  );

  const openGiftModal = useCallback(
    async (product: StarDayProduct | null = null, loginId: string | null = null) => {
      if (working) return;
      const result = await prepareGiftModalTarget(model, product, loginId);
      if ('error' in result) {
        setFeedback({ type: 'error', text: result.error });
        return;
      }
      setGiftTarget(result.target);
    },
    [model, setFeedback, working],
  );

  const clock = model?.calibration;
  const modalShared = {
    working,
    runLocked,
    onSuccess: handleSuccess,
    onRefresh: handleRefreshLocal,
  };

  return (
    <WorkspaceShell title="星动日">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              星动日
            </Title>
            <Text type="secondary">
              {model?.settings.signin_enabled
                ? `每日 ${model.settings.signin_time} 起自动签到 · 凭据准备 ${model.settings.session_prepare_time || '09:30'}`
                : '自动签到已关闭'}{' '}
              · {formatClockSummary(clock)}
            </Text>
          </div>
          <Space wrap>
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void refresh(true)}>
              刷新
            </Button>
            <Button
              icon={<ClockCircleOutlined />}
              disabled={working || clock?.state === 'running'}
              onClick={() =>
                void mutate(async () => {
                  const res = await calibrateStarDay();
                  setFeedback({
                    type: res.state === 'failed' ? 'error' : 'success',
                    text:
                      res.state === 'ready'
                        ? '统一时间校准完成，所有账号共用。'
                        : res.message || '正在统一校准。',
                  });
                })
              }
            >
              统一校时
            </Button>
            <Button
              icon={<SettingOutlined />}
              disabled={working || !model}
              onClick={() => {
                if (model) setSettingsDraft({ ...model.settings });
              }}
            >
              自动设置
            </Button>
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              disabled={working || !(model?.accounts ?? []).some((a) => a.status === 'active')}
              onClick={() =>
                void mutate(async () => {
                  const res = await triggerStarDaySignin();
                  setFeedback({ type: 'success', text: res.message });
                })
              }
            >
              一键签到
            </Button>
          </Space>
        </Flex>

        {model?.warning && <Alert type="warning" showIcon title={model.warning} />}
        {feedback && <Alert type={feedback.type} showIcon title={feedback.text} />}

        <Card size="small">
          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            items={[
              {
                key: 'accounts',
                label: `账号签到与状态 (${model?.accounts.length ?? 0})`,
                children: (
                  <StarDayAccountsTab
                    accounts={model?.accounts ?? []}
                    signinEnabled={Boolean(model?.settings.signin_enabled)}
                    loading={loading}
                    working={working}
                    mutate={mutate}
                    onFeedback={setFeedback}
                    onOpenSms={setSmsAccount}
                    onOpenClaim={(loginId) => openClaimModal(true, null, loginId)}
                    onOpenGift={(loginId) => void openGiftModal(null, loginId)}
                    onOpenRecords={handleOpenRecords}
                  />
                ),
              },
              {
                key: 'benefits',
                label: `每月权益与抢购 (${model?.jobs.length ?? 0})`,
                children: (
                  <StarDayBenefitsTab
                    products={model?.products ?? []}
                    jobs={model?.jobs ?? []}
                    working={working}
                    mutate={mutate}
                    onProductsLoaded={handleProductsLoaded}
                    onFeedback={setFeedback}
                    onOpenImmediateClaim={(product) => openClaimModal(true, product)}
                    onOpenReservation={(product) => openClaimModal(false, product)}
                    onOpenGift={(product) => void openGiftModal(product)}
                    onOpenRecords={handleOpenRecords}
                  />
                ),
              },
            ]}
          />
        </Card>
      </Flex>

      <StarDaySettingsModal
        initialSettings={settingsDraft}
        onClose={() => setSettingsDraft(null)}
        {...modalShared}
      />
      <StarDayClaimModal
        request={claimRequest}
        accounts={model?.accounts ?? []}
        onClose={() => setClaimRequest(null)}
        {...modalShared}
      />
      <StarDayGiftModal
        target={giftTarget}
        onClose={() => setGiftTarget(null)}
        {...modalShared}
      />
      <StarDaySmsModal
        account={smsAccount}
        onClose={() => setSmsAccount(null)}
        {...modalShared}
      />
      <StarDayRecordsDrawer records={recordsDrawer} onClose={() => setRecordsDrawer(null)} />
    </WorkspaceShell>
  );
}
