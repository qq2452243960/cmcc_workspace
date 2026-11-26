import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Tabs, Typography } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchBillQuery,
  fetchBillsAccounts,
  fetchServicesQuery,
  fetchUsageQuery,
} from '../../api/information';
import type { BillResponse, ServicesResponse, UsageResponse } from '../../api/information';
import type { AccountPublic } from '../../api/types';
import { AccountRail } from '../../components/AccountRail';
import { ApiError } from '../../core/http';
import { WORKSPACE_EVENTS, subscribeWindowEvents } from '../../shell/events';
import { useAccountEpoch } from '../../shell/hooks/useAccountEpoch';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import { BillsTab } from './BillsTab';
import { ServicesTab } from './ServicesTab';
import { UsageTab } from './UsageTab';

const { Text, Title } = Typography;

type InfoTabKey = 'usage' | 'bills' | 'services';

function initialTabFromHash(): InfoTabKey {
  const hash = window.location.hash;
  if (hash === '#bills-content') return 'bills';
  if (hash === '#services-content') return 'services';
  return 'usage';
}

export function InformationPage() {
  const [activeTab, setActiveTab] = useState<InfoTabKey>(initialTabFromHash);
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [months, setMonths] = useState<string[]>([]);
  const [loginId, setLoginId] = useState('');
  const [month, setMonth] = useState('');
  const [accountsRefreshing, setAccountsRefreshing] = useState(true);
  const [globalError, setGlobalError] = useState('');

  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState({ message: '', code: '' });

  const [bill, setBill] = useState<BillResponse | null>(null);
  const [billLoading, setBillLoading] = useState(false);
  const [billError, setBillError] = useState({ message: '', code: '' });

  const [services, setServices] = useState<ServicesResponse | null>(null);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [servicesError, setServicesError] = useState({ message: '', code: '' });

  const usageEpoch = useAccountEpoch();
  const billEpoch = useAccountEpoch();
  const servicesEpoch = useAccountEpoch();

  const loginIdRef = useRef(loginId);
  loginIdRef.current = loginId;
  const monthRef = useRef(month);
  monthRef.current = month;
  const usageRef = useRef(usage);
  usageRef.current = usage;
  const billRef = useRef(bill);
  billRef.current = bill;
  const servicesRef = useRef(services);
  servicesRef.current = services;

  const applyAccount = useCallback((account: AccountPublic | undefined, accountId: string) => {
    if (!account || account.id !== accountId) return;
    setAccounts((prev) =>
      prev.map((item) => {
        if (item.id !== accountId) return item;
        if ((account.credential_revision ?? 0) < (item.credential_revision ?? 0)) return item;
        return account;
      }),
    );
  }, []);

  const loadUsage = useCallback(
    async (targetId: string, sameAccount: boolean) => {
      const handle = usageEpoch.begin();
      const keepData = Boolean(sameAccount && usageRef.current);
      if (!keepData) setUsage(null);
      setUsageError({ message: '', code: '' });
      if (!targetId) {
        setUsageLoading(false);
        return;
      }
      setUsageLoading(true);
      try {
        const result = await fetchUsageQuery(targetId, handle.signal);
        if (!handle.isCurrent()) return;
        applyAccount(result.account, targetId);
        setUsage(result);
      } catch (error) {
        if (!handle.isCurrent()) return;
        if (error instanceof ApiError) {
          applyAccount(error.data.account as AccountPublic | undefined, targetId);
          setUsageError({ message: error.message, code: error.code });
        } else {
          setUsageError({
            message: error instanceof Error ? error.message : '套餐余量查询失败。',
            code: '',
          });
        }
        setUsage(null);
      } finally {
        if (handle.isCurrent()) setUsageLoading(false);
      }
    },
    [usageEpoch, applyAccount],
  );

  const loadBill = useCallback(
    async (targetId: string, targetMonth: string, sameAccount: boolean) => {
      const handle = billEpoch.begin();
      const keepData = Boolean(sameAccount && billRef.current && billRef.current.month === targetMonth);
      if (!keepData) setBill(null);
      setBillError({ message: '', code: '' });
      if (!targetId || !targetMonth) {
        setBillLoading(false);
        return;
      }
      setBillLoading(true);
      try {
        const result = await fetchBillQuery(targetId, targetMonth, handle.signal);
        if (!handle.isCurrent()) return;
        applyAccount(result.account, targetId);
        setBill(result);
      } catch (error) {
        if (!handle.isCurrent()) return;
        if (error instanceof ApiError) {
          applyAccount(error.data.account as AccountPublic | undefined, targetId);
          setBillError({ message: error.message, code: error.code });
        } else {
          setBillError({
            message: error instanceof Error ? error.message : '账单查询失败。',
            code: '',
          });
        }
        setBill(null);
      } finally {
        if (handle.isCurrent()) setBillLoading(false);
      }
    },
    [billEpoch, applyAccount],
  );

  const loadServices = useCallback(
    async (targetId: string, sameAccount: boolean) => {
      const handle = servicesEpoch.begin();
      const keepData = Boolean(sameAccount && servicesRef.current);
      if (!keepData) setServices(null);
      setServicesError({ message: '', code: '' });
      if (!targetId) {
        setServicesLoading(false);
        return;
      }
      setServicesLoading(true);
      try {
        const result = await fetchServicesQuery(targetId, handle.signal);
        if (!handle.isCurrent()) return;
        applyAccount(result.account, targetId);
        setServices(result);
      } catch (error) {
        if (!handle.isCurrent()) return;
        if (error instanceof ApiError) {
          applyAccount(error.data.account as AccountPublic | undefined, targetId);
          setServicesError({ message: error.message, code: error.code });
        } else {
          setServicesError({
            message: error instanceof Error ? error.message : '已订业务查询失败。',
            code: '',
          });
        }
        setServices(null);
      } finally {
        if (handle.isCurrent()) setServicesLoading(false);
      }
    },
    [servicesEpoch, applyAccount],
  );

  const loadAll = useCallback(
    async (targetId: string, targetMonth: string, sameAccount: boolean) => {
      await Promise.all([
        loadUsage(targetId, sameAccount),
        loadBill(targetId, targetMonth, sameAccount),
        loadServices(targetId, sameAccount),
      ]);
    },
    [loadUsage, loadBill, loadServices],
  );

  const refreshAll = useRefreshQueue(async () => {
    setAccountsRefreshing(true);
    setGlobalError('');
    try {
      const result = await fetchBillsAccounts();
      const nextMonths = [...new Set(result.months)].sort().reverse();
      const prevAccount = loginIdRef.current;
      const nextAccount = result.accounts.some((item) => item.id === prevAccount)
        ? prevAccount
        : result.accounts.find((item) => item.status === 'active')?.id
          ?? result.accounts[0]?.id
          ?? '';
      const prevMonth = monthRef.current;
      const nextMonth = nextMonths.includes(prevMonth)
        ? prevMonth
        : nextMonths.includes(result.default_month)
          ? result.default_month
          : nextMonths[0] ?? '';

      setAccounts(result.accounts);
      setMonths(nextMonths);
      setLoginId(nextAccount);
      setMonth(nextMonth);
      await loadAll(nextAccount, nextMonth, Boolean(nextAccount && nextAccount === prevAccount));
    } catch (error) {
      setGlobalError(error instanceof Error ? error.message : '账号或月份读取失败，请刷新重试。');
    } finally {
      setAccountsRefreshing(false);
    }
  });

  useEffect(() => {
    void refreshAll();
    return subscribeWindowEvents([WORKSPACE_EVENTS.accountsChanged], () => {
      void refreshAll();
    });
  }, [refreshAll]);

  const handleSelectAccount = useCallback(
    (nextId: string) => {
      const sameAccount = nextId === loginIdRef.current;
      setLoginId(nextId);
      void loadAll(nextId, monthRef.current, sameAccount);
    },
    [loadAll],
  );

  const handleChangeMonth = useCallback(
    (nextMonth: string) => {
      setMonth(nextMonth);
      void loadBill(loginIdRef.current, nextMonth, true);
    },
    [loadBill],
  );

  const selectedAccount = useMemo(
    () => accounts.find((item) => item.id === loginId),
    [accounts, loginId],
  );

  const railItems = useMemo(
    () =>
      accounts.map((account) => ({
        id: account.id,
        name: account.name || account.phone_masked,
        phoneMasked: account.phone_masked,
        status: account.status,
      })),
    [accounts],
  );

  const busy = accountsRefreshing || usageLoading || billLoading || servicesLoading;

  return (
    <WorkspaceShell title="信息查询">
      <Flex vertical gap={16}>
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <Title level={4} style={{ margin: 0 }}>
              信息查询
            </Title>
            <Text type="secondary">
              {selectedAccount
                ? `${selectedAccount.name || selectedAccount.phone_masked} · ${selectedAccount.phone_masked}`
                : '选择账号查询套餐余量、月度账单和已订业务'}
            </Text>
          </div>
          <Button
            icon={<ReloadOutlined />}
            loading={busy}
            onClick={() => void refreshAll()}
          >
            刷新信息
          </Button>
        </Flex>

        {globalError && <Alert type="error" showIcon title={globalError} />}

        <div className="ws-account-layout">
          <AccountRail
            items={railItems}
            selectedId={loginId}
            onSelect={handleSelectAccount}
            emptyText="请先通过账号管理登录"
          />

          <Flex vertical gap={12} style={{ minWidth: 0 }}>
            <Card size="small">
              <Tabs
                activeKey={activeTab}
                onChange={(key) => setActiveTab(key as InfoTabKey)}
                items={[
                  {
                    key: 'usage',
                    label: '套餐余量',
                    children: (
                      <UsageTab
                        selectedAccount={selectedAccount}
                        usage={usage}
                        loading={usageLoading}
                        refreshingAccounts={accountsRefreshing}
                        errorMessage={usageError.message}
                        errorCode={usageError.code}
                      />
                    ),
                  },
                  {
                    key: 'bills',
                    label: '月度账单',
                    children: (
                      <BillsTab
                        selectedAccount={selectedAccount}
                        months={months}
                        month={month}
                        onChangeMonth={handleChangeMonth}
                        bill={bill}
                        loading={billLoading}
                        refreshingAccounts={accountsRefreshing}
                        errorMessage={billError.message}
                        errorCode={billError.code}
                      />
                    ),
                  },
                  {
                    key: 'services',
                    label: '已订业务',
                    children: (
                      <ServicesTab
                        selectedAccount={selectedAccount}
                        services={services}
                        loading={servicesLoading}
                        refreshingAccounts={accountsRefreshing}
                        errorMessage={servicesError.message}
                        errorCode={servicesError.code}
                        onApplyAccount={applyAccount}
                        onReloadServices={() => void loadServices(loginIdRef.current, true)}
                      />
                    ),
                  },
                ]}
              />
            </Card>
            <Text type="secondary" style={{ fontSize: 12 }}>
              余量和已订业务为查询时的当前信息，账单按所选月份展示；“—”表示官方未提供该项信息。
            </Text>
          </Flex>
        </div>
      </Flex>
    </WorkspaceShell>
  );
}
