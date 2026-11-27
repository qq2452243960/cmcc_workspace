import { PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Space, Tabs, Typography } from 'antd';
import { useCallback, useMemo, useState } from 'react';
import { AccountRail } from '../../components/AccountRail';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import { RechargeActivityTab } from './RechargeActivityTab';
import { RechargeCheckinTab } from './RechargeCheckinTab';
import { RechargeDrawers } from './RechargeDrawers';
import { RechargeModals } from './RechargeModals';
import {
  DEFAULT_CHECKIN_SETTINGS,
  buildTaskRows,
  currentWednesdayDate,
  isWednesdayOpen,
} from './rechargeModel';
import { RechargeTasksTab } from './RechargeTasksTab';
import { useRechargeWorkspace } from './useRechargeWorkspace';

const { Text, Title } = Typography;

export function RechargePage() {
  const ws = useRechargeWorkspace();
  const [filteredTaskCount, setFilteredTaskCount] = useState<number | null>(null);

  const handleTaskVisibleCountChange = useCallback((count: number) => {
    setFilteredTaskCount((prev) => (prev === count ? prev : count));
  }, []);

  const wedWeek = currentWednesdayDate(ws.data?.server_time);
  const wednesdayOpen = isWednesdayOpen(ws.data?.server_time);
  const checkinSettings = ws.data?.checkin?.settings ?? DEFAULT_CHECKIN_SETTINGS;

  const baseTaskRows = useMemo(
    () =>
      buildTaskRows({
        accounts: ws.accounts,
        logins: ws.logins,
        jobs: ws.jobs,
        selectedLogin: ws.selectedLogin,
        wedWeek,
      }),
    [ws.accounts, ws.logins, ws.jobs, ws.selectedLogin, wedWeek],
  );

  const railItems = useMemo(
    () =>
      ws.logins.map((l) => ({
        id: l.id,
        name: l.name || l.phone_masked,
        phoneMasked: l.phone_masked,
        status: l.status,
      })),
    [ws.logins],
  );

  const detailJob = ws.detailJobId ? (ws.jobs[ws.detailJobId] ?? null) : null;
  const detailAccount = ws.detailJobId
    ? (ws.accounts.find((a) => a.id === ws.detailJobId) ?? null)
    : null;
  const taskTabCount = filteredTaskCount ?? baseTaskRows.length;

  return (
    <WorkspaceShell title="周三充值日">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              周三充值日
            </Title>
            <Text type="secondary">
              每周三北京时间 07:55 自动准备 APP 凭据和活动会话、08:00 开始领取；所有有效共享账号自动纳入。
            </Text>
          </div>
          <Space wrap>
            <Button
              icon={<ReloadOutlined />}
              loading={ws.loading}
              onClick={() =>
                ws.activeTab === 'checkin'
                  ? void ws.handleRunCheckins(ws.scopedLogins, false)
                  : void ws.refresh()
              }
            >
              刷新
            </Button>
            {ws.activeTab === 'activity' && (
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                disabled={ws.mutation || !wednesdayOpen || ws.weeklyClaimAccountIds.length === 0}
                onClick={() => void ws.handleRunWeeklyClaims()}
              >
                立即抢券
              </Button>
            )}
          </Space>
        </Flex>

        {ws.data?.warning && <Alert type="warning" showIcon title={ws.data.warning} />}
        {ws.feedback && <Alert type={ws.feedback.type} showIcon title={ws.feedback.text} />}

        <div className="ws-account-layout">
          <AccountRail
            items={railItems}
            selectedId={ws.selectedLogin}
            onSelect={ws.setSelectedLogin}
            allowAll
            allLabel="全部账号"
            allCount={ws.logins.filter((l) => l.status === 'active').length}
            emptyText="请先通过账号管理登录"
          />

          <Card size="small" style={{ minWidth: 0 }}>
            <Tabs
              activeKey={ws.activeTab}
              onChange={ws.handleTabChange}
              items={[
                {
                  key: 'activity',
                  label: '周三领券',
                  children: (
                    <RechargeActivityTab
                      serverTime={ws.data?.server_time}
                      loading={ws.loading}
                      scopedLogins={ws.scopedLogins}
                      accounts={ws.accounts}
                      jobs={ws.jobs}
                      wedWeek={wedWeek}
                      busyLogins={ws.busyLogins}
                      onQueryStatus={ws.queryAccountStatus}
                      onOpenPrizes={ws.openPrizesForLogin}
                      onOpenDetail={ws.openDetailJob}
                    />
                  ),
                },
                {
                  key: 'checkin',
                  label: '连续打卡',
                  children: (
                    <RechargeCheckinTab
                      loading={ws.loading}
                      scopedLogins={ws.scopedLogins}
                      checkin={ws.data?.checkin}
                      todayStr={ws.todayStr}
                      signBusy={ws.signBusy}
                      onOpenSettings={ws.openCheckinSettings}
                      onRunCheckins={ws.handleRunCheckins}
                      onOpenInvite={ws.openInviteForLogin}
                    />
                  ),
                },
                {
                  key: 'tasks',
                  label: `任务记录 (${taskTabCount})`,
                  children: (
                    <RechargeTasksTab
                      loading={ws.loading}
                      mutation={ws.mutation}
                      selectedLogin={ws.selectedLogin}
                      selectionResetKey={ws.taskSelectionResetKey}
                      rows={baseTaskRows}
                      onOpenDetail={ws.openDetailJob}
                      onRequestStop={ws.openStopModal}
                      onVisibleCountChange={handleTaskVisibleCountChange}
                    />
                  ),
                },
              ]}
            />
          </Card>
        </div>
      </Flex>

      <RechargeDrawers
        prizesDrawer={ws.prizesDrawer}
        onClosePrizes={ws.closePrizesDrawer}
        detailJobId={ws.detailJobId}
        detailAccount={detailAccount}
        detailJob={detailJob}
        onCloseDetail={ws.closeDetailJob}
      />

      <RechargeModals
        mutation={ws.mutation}
        stopIds={ws.stopIds}
        stopError={ws.stopError}
        onConfirmStop={ws.handleConfirmStop}
        onCloseStop={ws.closeStopModal}
        checkinSettingsOpen={ws.checkinSettingsOpen}
        checkinSettings={checkinSettings}
        checkinConfigError={ws.checkinConfigError}
        onSaveCheckinSettings={ws.handleSaveCheckinSettings}
        onCloseCheckinSettings={ws.closeCheckinSettings}
        inviteModal={ws.inviteModal}
        onCloseInvite={ws.closeInviteModal}
        onCopyInviteText={ws.copyInviteText}
      />
    </WorkspaceShell>
  );
}
