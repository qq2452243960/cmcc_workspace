import {
  AppstoreOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  CloudDownloadOutlined,
  DeleteOutlined,
  ExportOutlined,
  GlobalOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Flex,
  Input,
  InputNumber,
  Modal,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  theme as antdTheme,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deletePlatform,
  fetchAccessStatus,
  fetchNetworkStatusFull,
  fetchPlatforms,
  saveAccessPassword,
  saveFeatureOrder,
  saveNetworkSettings,
  toggleFeatureEnabled,
  uploadActivityPackage,
} from '../../api/platforms';
import type {
  AccessStatusResponse,
  NetworkStatusFull,
  PlatformItem,
} from '../../api/platforms';
import {
  fetchFeatures,
  fetchUpdates,
  postAccessLogout,
} from '../../api/shell';
import type { UpdateStatus } from '../../api/types';
import { ApiError } from '../../core/http';
import { getPageContext } from '../../core/meta';
import { WORKSPACE_EVENTS } from '../../core/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import { WorkspaceShell } from '../../shell/WorkspaceShell';

const { Paragraph, Text, Title } = Typography;

const STATE_LABELS: Record<string, { label: string; color: string }> = {
  running: { label: '运行中', color: 'success' },
  expired: { label: '已到期 · 已停止', color: 'default' },
  deleted: { label: '已移除', color: 'default' },
  pending: { label: '待重启生效', color: 'processing' },
  'load-failed': { label: '加载失败', color: 'error' },
};

function formatBeijingTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function initialTabFromHash(): string {
  const hash = window.location.hash;
  if (hash === '#network-settings-form' || hash === '#network') return 'network';
  if (hash === '#access-form' || hash === '#access') return 'access';
  if (hash === '#updates-settings' || hash === '#updates') return 'updates';
  return 'features';
}

export function PlatformsPage() {
  const { token } = antdTheme.useToken();
  const pageContext = getPageContext();
  const [activeTab, setActiveTab] = useState(initialTabFromHash);

  // Features & Packages state
  const [rows, setRows] = useState<PlatformItem[]>([]);
  const [defaultOrder, setDefaultOrder] = useState<string[]>([]);
  const [featuresLoading, setFeaturesLoading] = useState(true);
  const [featuresWorking, setFeaturesWorking] = useState(false);
  const [platformFeedback, setPlatformFeedback] = useState<{
    type: 'success' | 'error' | 'warning';
    text: string;
  } | null>(null);
  const [packageFeedback, setPackageFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [packageSignature, setPackageSignature] = useState('');
  const packageSignatureRef = useRef('');
  packageSignatureRef.current = packageSignature;
  const [deleteTarget, setDeleteTarget] = useState<PlatformItem | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Network state
  const [network, setNetwork] = useState<NetworkStatusFull | null>(null);
  const [netIpv4, setNetIpv4] = useState(false);
  const [netIpv6, setNetIpv6] = useState(false);
  const [netCustom, setNetCustom] = useState(false);
  const [netPort, setNetPort] = useState<number>(5500);
  const [netAddresses, setNetAddresses] = useState<string[]>([]);
  const [netDirty, setNetDirty] = useState(false);
  const [netPortEdited, setNetPortEdited] = useState(false);
  const [netSaving, setNetSaving] = useState(false);
  const [netFeedback, setNetFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    urls?: string[];
  } | null>(null);

  // Access password state
  const [accessStatus, setAccessStatus] = useState<AccessStatusResponse | null>(null);
  const managePackages =
    pageContext.managePackages !== undefined
      ? Boolean(pageContext.managePackages)
      : Boolean(accessStatus?.local);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessDeadline, setAccessDeadline] = useState(0);
  const [accessNow, setAccessNow] = useState(() => Date.now());
  const [accessFeedback, setAccessFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Updates state
  const [updates, setUpdates] = useState<UpdateStatus | null>(null);
  const [updatesBusy, setUpdatesBusy] = useState(false);
  const [updatesError, setUpdatesError] = useState('');

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const netDirtyRef = useRef(netDirty);
  netDirtyRef.current = netDirty;
  const featuresWorkingRef = useRef(false);

  const setFeaturesWorkingSync = useCallback((value: boolean) => {
    featuresWorkingRef.current = value;
    setFeaturesWorking(value);
  }, []);

  const refreshPlatforms = useRefreshQueue(async () => {
    if (featuresWorkingRef.current) return;
    try {
      const [platRes, featRes] = await Promise.all([fetchPlatforms(), fetchFeatures()]);
      if (featuresWorkingRef.current) return;
      const order =
        featRes.default_order
        ?? featRes.features.filter((row) => row.state !== 'deleted').map((row) => row.id);
      setDefaultOrder(order);
      const byId = new Map(platRes.platforms.map((row) => [row.id, row]));
      const merged: PlatformItem[] = [
        ...featRes.features.map((feat) => ({
          id: feat.id,
          title: feat.title,
          home: feat.home,
          navigation: feat.navigation,
          temporary: feat.temporary,
          can_delete: feat.can_delete,
          state: feat.state ?? 'running',
          active: feat.active,
          enabled: feat.enabled,
          end_at: feat.end_at,
          server_time: feat.server_time ?? undefined,
          ...(byId.get(feat.id) ?? {}),
        })),
        ...platRes.platforms.filter(
          (plat) => !featRes.features.some((feat) => feat.id === plat.id),
        ),
      ].filter((item) => item.state !== 'deleted' || item.removal_pending);
      setRows(merged);
      if (platRes.warning) {
        setPlatformFeedback({ type: 'warning', text: platRes.warning });
      }
    } catch (error) {
      setPlatformFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '暂时无法读取功能状态。',
      });
    } finally {
      setFeaturesLoading(false);
    }
  });

  const refreshNetwork = useRefreshQueue<boolean | undefined>(async (force) => {
    try {
      const data = await fetchNetworkStatusFull(Boolean(force));
      setNetwork(data);
      if (!netDirtyRef.current) {
        setNetIpv4(data.settings.ipv4);
        setNetIpv6(data.settings.ipv6);
        setNetCustom(data.settings.custom);
        setNetAddresses(data.settings.addresses);
        setNetPort(data.port);
      }
    } catch (error) {
      setNetFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '网络设置读取失败。',
      });
    }
  });

  const refreshAccess = useCallback(async () => {
    try {
      const data = await fetchAccessStatus();
      setAccessStatus(data);
      if (data.retry_after > 0) {
        setAccessDeadline(Date.now() + data.retry_after * 1000);
        setAccessNow(Date.now());
      }
    } catch (error) {
      setAccessFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '无法读取访问设置。',
      });
    }
  }, []);

  const refreshUpdates = useCallback(async (force = false) => {
    setUpdatesBusy(true);
    setUpdatesError('');
    try {
      const data = await fetchUpdates(force);
      setUpdates(data);
    } catch (error) {
      setUpdatesError(error instanceof Error ? error.message : '无法读取更新信息。');
    } finally {
      setUpdatesBusy(false);
    }
  }, []);

  useEffect(() => {
    void refreshPlatforms();
    void refreshNetwork(false);
    void refreshAccess();
    void refreshUpdates(false);
    const onFocus = () => {
      void refreshPlatforms();
      if (activeTabRef.current === 'network') {
        void refreshNetwork(false);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshPlatforms, refreshNetwork, refreshAccess, refreshUpdates]);

  useVisibilityPoll(() => {
    void refreshPlatforms();
    if (activeTab === 'network' && !netSaving) {
      void refreshNetwork(false);
    }
  }, 5000);

  useEffect(() => {
    if (accessDeadline <= Date.now()) return;
    const timer = window.setInterval(() => {
      const ts = Date.now();
      setAccessNow(ts);
      if (ts >= accessDeadline) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [accessDeadline]);

  const sortableIds = useMemo(
    () =>
      rows
        .filter((item) => defaultOrder.includes(item.id) && item.state !== 'deleted')
        .map((item) => item.id),
    [rows, defaultOrder],
  );

  const isDefaultOrder =
    sortableIds.length === defaultOrder.length
    && sortableIds.every((id, idx) => id === defaultOrder[idx]);

  const handleSaveOrder = useCallback(
    async (ids: string[]) => {
      if (featuresWorkingRef.current) return;
      setFeaturesWorkingSync(true);
      try {
        const res = await saveFeatureOrder(ids);
        setPlatformFeedback({ type: 'success', text: res.message || '功能顺序已保存。' });
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.featuresChanged));
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.platformsChanged));
      } catch (error) {
        setPlatformFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '排序保存失败。',
        });
      } finally {
        setFeaturesWorkingSync(false);
        await refreshPlatforms();
      }
    },
    [refreshPlatforms, setFeaturesWorkingSync],
  );

  const handleToggleFeature = useCallback(
    async (record: PlatformItem, enabled: boolean) => {
      if (featuresWorkingRef.current) return;
      setFeaturesWorkingSync(true);
      try {
        const res = await toggleFeatureEnabled(record.id, enabled);
        setPlatformFeedback({ type: 'success', text: res.message || '开关已更新。' });
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.featuresChanged));
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.platformsChanged));
      } catch (error) {
        setPlatformFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '开关保存失败。',
        });
      } finally {
        setFeaturesWorkingSync(false);
        await refreshPlatforms();
      }
    },
    [refreshPlatforms, setFeaturesWorkingSync],
  );

  const handleImportPackage = async (file: File) => {
    if (featuresWorkingRef.current) return;
    const signature = packageSignatureRef.current.trim();
    const signatureNotice = signature
      ? '本次导入将附带您填写的 Ed25519 签名（X-Package-Signature）进行验签。'
      : '当前未填写 Ed25519 签名（默认会拒绝未签名活动包，仅在显式开启本地开发调试模式时允许未签名第三方包）。';
    if (
      !window.confirm(
        `确定导入活动包「${file.name}」？\n\n安全提示：活动包将在工具台主 Python 进程内直接加载执行（高信任边界，非沙箱隔离），请仅导入受信任官方渠道文件。${signatureNotice}`,
      )
    ) {
      return;
    }
    setFeaturesWorkingSync(true);
    setPackageFeedback({ type: 'info', text: '正在校验并导入活动包…' });
    try {
      const res = await uploadActivityPackage(file, signature || undefined);
      setPackageSignature('');
      setPackageFeedback({ type: 'success', text: res.message });
    } catch (error) {
      setPackageFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '活动包导入失败。',
      });
    } finally {
      setFeaturesWorkingSync(false);
      await refreshPlatforms();
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteConfirmText !== deleteTarget.id || featuresWorkingRef.current) return;
    setFeaturesWorkingSync(true);
    setDeleteError('');
    try {
      const res = await deletePlatform(deleteTarget.id, deleteConfirmText);
      setDeleteTarget(null);
      setDeleteConfirmText('');
      setPlatformFeedback({ type: 'success', text: res.message });
      window.dispatchEvent(new Event(WORKSPACE_EVENTS.platformsChanged));
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : '活动移除未完成。');
    } finally {
      setFeaturesWorkingSync(false);
      await refreshPlatforms();
    }
  };

  const handleSaveNetwork = async () => {
    if (!network?.managed || netSaving) return;
    setNetSaving(true);
    setNetFeedback(null);
    try {
      const payload: {
        ipv4: boolean;
        ipv6: boolean;
        custom: boolean;
        addresses: string[];
        port?: number;
      } = {
        ipv4: netIpv4,
        ipv6: netIpv6,
        custom: netCustom,
        addresses: netAddresses,
      };
      if (network.port_editable && netPortEdited) {
        if (!Number.isInteger(netPort) || netPort < 1 || netPort > 65535) {
          throw new Error('端口请输入 1 至 65535 的整数。');
        }
        if (netPort !== network.port || (network.settings.port !== undefined && netPort !== network.settings.port)) {
          payload.port = netPort;
        }
      }
      const res = await saveNetworkSettings(payload);
      setNetDirty(false);
      setNetPortEdited(false);
      setNetwork(res);
      setNetIpv4(res.settings.ipv4);
      setNetIpv6(res.settings.ipv6);
      setNetCustom(res.settings.custom);
      setNetAddresses(res.settings.addresses);
      setNetPort(res.port);

      if (res.port_changed && payload.port === res.port) {
        const target = new URL(window.location.href);
        target.port = String(res.port);
        const currentAddr = res.addresses.find((row) => {
          try {
            return new URL(row.url).hostname === target.hostname;
          } catch {
            return false;
          }
        });
        if (currentAddr && !currentAddr.listening) {
          const urls = [...(res.listening.ipv4 ?? []), ...(res.listening.ipv6 ?? [])];
          setNetFeedback({
            type: 'success',
            text: '监听已重启。当前地址未启用，请使用以下可用访问地址：',
            urls: urls.length > 0 ? urls : res.local,
          });
          return;
        }
        if (window.sessionStorage.getItem('desktop-client') === '1') {
          target.searchParams.set('desktop', '1');
        }
        window.location.replace(target.href);
        return;
      }
      setNetFeedback({ type: 'success', text: res.message || '网络监听设置已保存。' });
    } catch (error) {
      setNetFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '保存监听设置失败。',
      });
    } finally {
      setNetSaving(false);
    }
  };

  const handleSavePassword = async () => {
    if (accessBusy || Date.now() < accessDeadline) return;
    if (newPassword.length < 8) {
      setAccessFeedback({ type: 'error', text: '新访问密码至少 8 位。' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setAccessFeedback({ type: 'error', text: '两次输入的密码不一致。' });
      return;
    }
    setAccessBusy(true);
    setAccessFeedback(null);
    try {
      const res = await saveAccessPassword({
        password: newPassword,
        confirmation: confirmPassword,
        current_password: currentPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setAccessStatus((prev) =>
        prev ? { ...prev, configured: true, authenticated: true, retry_after: 0 } : prev,
      );
      setAccessFeedback({ type: 'success', text: res.message || '访问密码已更新。' });
    } catch (error) {
      if (error instanceof ApiError && error.retryAfter > 0) {
        setAccessDeadline(Date.now() + error.retryAfter * 1000);
        setAccessNow(Date.now());
      }
      setAccessFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '密码保存失败。',
      });
    } finally {
      setAccessBusy(false);
    }
  };

  const handleAccessLogout = async () => {
    setAccessBusy(true);
    try {
      await postAccessLogout();
      window.location.replace('/access');
    } catch (error) {
      setAccessFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '退出失败，请稍后重试。',
      });
      setAccessBusy(false);
    }
  };

  const columns: TableColumnsType<PlatformItem> = [
    {
      title: '功能名称',
      key: 'title',
      render: (_, record) => (
        <Flex vertical gap={2}>
          <Text strong>{record.title}</Text>
          {record.navigation === 'checkin' && (
            <Text type="secondary" style={{ fontSize: 11 }}>
              入口位于“签到有礼”内
            </Text>
          )}
          {record.version && (
            <Text type="secondary" style={{ fontSize: 11 }}>
              版本 {record.version}
            </Text>
          )}
          {record.pending_version && (
            <Text type="warning" style={{ fontSize: 11 }}>
              {record.state === 'pending'
                ? `版本 ${record.pending_version}`
                : `${record.pending_version} 待重启生效`}
            </Text>
          )}
          {record.failed_version && (
            <Text type="danger" style={{ fontSize: 11 }}>
              {record.failed_version} 加载失败，请检查活动包或导入更新版本
            </Text>
          )}
          {record.state === 'deleted' && record.deleted_at && (
            <Text type="secondary" style={{ fontSize: 11 }}>
              移除于 {formatBeijingTime(record.deleted_at)}
            </Text>
          )}
        </Flex>
      ),
    },
    {
      title: '类型',
      key: 'kind',
      width: 96,
      render: (_, record) =>
        record.temporary ? '短期活动' : record.can_delete === false ? '常驻功能' : '长期活动',
    },
    {
      title: '运行状态',
      key: 'state',
      width: 145,
      render: (_, record) => {
        const soldOut = record.state === 'expired' && record.end_reason === 'sold_out';
        if (record.removal_pending) {
          return <Tag color="warning" variant="filled">已停止 · 待清理</Tag>;
        }
        if (soldOut) {
          return <Tag variant="filled">红包已领完 · 已停止</Tag>;
        }
        if (record.state === 'running' && record.enabled === false) {
          return <Tag variant="filled">已关闭</Tag>;
        }
        const meta = STATE_LABELS[record.state] ?? { label: record.state, color: 'default' };
        return <Tag color={meta.color} variant="filled">{meta.label}</Tag>;
      },
    },
    {
      title: '结束时间',
      dataIndex: 'end_at',
      key: 'end_at',
      width: 165,
      render: (value?: string | null) => (
        <Text type="secondary" className="tabular-nums ws-nowrap" style={{ fontSize: 12 }}>
          {formatBeijingTime(value)}
        </Text>
      ),
    },
    {
      title: '启用',
      key: 'enabled',
      width: 75,
      render: (_, record) =>
        record.state === 'running' ? (
          <Switch
            size="small"
            checked={record.enabled !== false}
            disabled={featuresWorking}
            aria-label={`启用${record.title}`}
            onChange={(checked) => void handleToggleFeature(record, checked)}
          />
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: '排序',
      key: 'order',
      width: 120,
      render: (_, record) => {
        const pos = sortableIds.indexOf(record.id);
        if (pos < 0) return <Text type="secondary">—</Text>;
        const move = (offset: number) => {
          const next = [...sortableIds];
          const target = next[pos + offset];
          const current = next[pos];
          if (!target || !current) return;
          next[pos] = target;
          next[pos + offset] = current;
          void handleSaveOrder(next);
        };
        return (
          <Space size={4}>
            <Text type="secondary" className="tabular-nums" style={{ minWidth: 18 }}>
              {pos + 1}
            </Text>
            <Button
              size="small"
              icon={<ArrowUpOutlined />}
              aria-label={`上移${record.title}`}
              disabled={featuresWorking || pos === 0}
              onClick={() => move(-1)}
            />
            <Button
              size="small"
              icon={<ArrowDownOutlined />}
              aria-label={`下移${record.title}`}
              disabled={featuresWorking || pos === sortableIds.length - 1}
              onClick={() => move(1)}
            />
          </Space>
        );
      },
    },
    {
      title: '操作',
      key: 'actions',
      width: 185,
      render: (_, record) => (
        <Space size={6} wrap>
          {record.active && (
            <Button size="small" type="link" href={record.home} style={{ paddingInline: 0 }}>
              打开
            </Button>
          )}
          {managePackages
            && record.state !== 'deleted'
            && (record.version || record.pending_version || record.failed_version) && (
              <Button
                size="small"
                type="link"
                icon={<ExportOutlined />}
                href={`/api/platforms/${encodeURIComponent(record.id)}/package`}
                style={{ paddingInline: 0 }}
              >
                导出
              </Button>
            )}
          {record.can_delete !== false && (record.state !== 'deleted' || record.removal_pending) && (
            <Button
              size="small"
              danger
              type="link"
              icon={<DeleteOutlined />}
              disabled={featuresWorking}
              style={{ paddingInline: 0 }}
              onClick={() => {
                setDeleteTarget(record);
                setDeleteConfirmText('');
                setDeleteError('');
              }}
            >
              {record.removal_pending ? '继续清理' : '移除'}
            </Button>
          )}
        </Space>
      ),
    },
  ];

  const accessCooldown = Math.max(0, Math.ceil((accessDeadline - accessNow) / 1000));
  const missingCustomAddrs = (network?.unavailable ?? []).filter((addr) =>
    netAddresses.includes(addr),
  );
  const netWarning =
    network?.warning
    || network?.address_warning
    || (netCustom && missingCustomAddrs.length > 0
      ? `所选地址暂不可用，已关联的网卡恢复后会自动更新：${missingCustomAddrs.join('、')}`
      : '');

  const activePlatformCount = useMemo(
    () => rows.filter((r) => r.state !== 'deleted').length,
    [rows],
  );
  const enabledPlatformCount = useMemo(
    () => rows.filter((r) => r.state === 'running' && r.enabled !== false).length,
    [rows],
  );

  return (
    <WorkspaceShell title="平台管理">
      <Flex vertical gap={16}>
        <section className="ws-page-hero">
          <Flex vertical gap={4} style={{ minWidth: 0 }}>
            <Title
              level={1}
              className="ws-heading-balance"
              style={{ margin: 0, fontSize: '1.375rem', lineHeight: 1.3 }}
            >
              平台管理
            </Title>
            <Text type="secondary" className="ws-prose-pretty" style={{ fontSize: '0.875rem' }}>
              管理功能开关与排序、活动包导入导出、网络监听、访问密码与版本更新。
            </Text>
          </Flex>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => {
              void refreshPlatforms();
              void refreshNetwork(activeTab === 'network');
              void refreshAccess();
              void refreshUpdates(false);
            }}
          >
            刷新
          </Button>
        </section>

        <div className="ws-platform-stats">
          <div className="ws-platform-stat">
            <span
              aria-hidden="true"
              className="ws-kpi-icon"
              style={{ background: token.colorPrimaryBg, color: token.colorPrimary }}
            >
              <AppstoreOutlined />
            </span>
            <Flex vertical gap={2} style={{ minWidth: 0 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                已启用模块
              </Text>
              <Text strong className="tabular-nums" style={{ fontSize: 18, lineHeight: 1.3 }}>
                {enabledPlatformCount} / {activePlatformCount}
              </Text>
            </Flex>
          </div>
          <div className="ws-platform-stat">
            <span
              aria-hidden="true"
              className="ws-kpi-icon"
              style={{ background: token.colorSuccessBg, color: token.colorSuccess }}
            >
              <GlobalOutlined />
            </span>
            <Flex vertical gap={2} style={{ minWidth: 0 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                服务监听端口
              </Text>
              <Text strong className="tabular-nums ws-clamp-1" style={{ fontSize: 16, lineHeight: 1.35 }}>
                {network
                  ? `:${network.port} · ${(network.active ?? network.settings).ipv4 || (network.active ?? network.settings).ipv6 ? '局域网可达' : '仅本机'}`
                  : '读取中…'}
              </Text>
            </Flex>
          </div>
          <div className="ws-platform-stat">
            <span
              aria-hidden="true"
              className="ws-kpi-icon"
              style={{
                background: updates?.available ? token.colorWarningBg : token.colorInfoBg,
                color: updates?.available ? token.colorWarning : token.colorInfo,
              }}
            >
              <SafetyCertificateOutlined />
            </span>
            <Flex vertical gap={2} style={{ minWidth: 0 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                访问保护与版本
              </Text>
              <Text strong className="tabular-nums ws-clamp-1" style={{ fontSize: 16, lineHeight: 1.35 }}>
                {updates ? `v${updates.current_version}` : '—'}
                {accessStatus ? ` · ${accessStatus.configured ? '已设密码' : '未设密码'}` : ''}
              </Text>
            </Flex>
          </div>
        </div>

        <Card size="small">
          <Tabs
            activeKey={activeTab}
            onChange={(key) => {
              setActiveTab(key);
              if (key === 'network' && !netSaving) {
                void refreshNetwork(false);
              }
            }}
            items={[
              {
                key: 'features',
                icon: <AppstoreOutlined />,
                label: `功能与活动包 (${activePlatformCount})`,
                children: (
                  <Flex vertical gap={12}>
                    <Flex align="center" justify="space-between" wrap gap={8}>
                      <Text type="secondary" style={{ fontSize: 13 }}>
                        关闭后停止后台任务与业务请求，配置和记录保留；重新开启立即生效。
                      </Text>
                      <Space size={8} wrap>
                        {managePackages && (
                          <>
                            <input
                              ref={fileInputRef}
                              type="file"
                              accept=".zip,application/zip"
                              style={{ display: 'none' }}
                              onChange={(event) => {
                                const file = event.target.files?.[0];
                                event.target.value = '';
                                if (file) void handleImportPackage(file);
                              }}
                            />
                            <Button
                              icon={<UploadOutlined />}
                              disabled={featuresWorking}
                              onClick={() => fileInputRef.current?.click()}
                            >
                              导入活动包
                            </Button>
                          </>
                        )}
                        <Button
                          disabled={featuresWorking || isDefaultOrder}
                          onClick={() => void handleSaveOrder([...defaultOrder])}
                        >
                          恢复默认顺序
                        </Button>
                      </Space>
                    </Flex>

                    {managePackages && (
                      <Flex
                        vertical
                        gap={6}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 8,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          background: token.colorFillAlter,
                        }}
                      >
                        <label htmlFor="platforms-package-signature">
                          <Text strong style={{ fontSize: 12 }}>
                            活动包 Ed25519 签名（可选，粘贴 .sig 文本）
                          </Text>
                        </label>
                        <Input
                          id="platforms-package-signature"
                          size="small"
                          allowClear
                          disabled={featuresWorking}
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          aria-describedby="platforms-package-trust-note"
                          placeholder="粘贴 .sig 文件中的 Base64/Hex 签名，随后点击“导入活动包”选择 ZIP 文件"
                          value={packageSignature}
                          onChange={(event) => setPackageSignature(event.target.value)}
                        />
                        <Text
                          id="platforms-package-trust-note"
                          type="secondary"
                          style={{ fontSize: 12 }}
                        >
                          安全提示：活动包将在工具台主 Python 进程内直接加载执行（高信任边界，非沙箱隔离），请仅导入受信任来源的官方签名包；默认禁止未签名导入，且任何情况下均禁止未签名包覆盖内置活动。
                        </Text>
                      </Flex>
                    )}

                    {platformFeedback && (
                      <Alert type={platformFeedback.type} showIcon title={platformFeedback.text} />
                    )}
                    {packageFeedback && (
                      <Alert type={packageFeedback.type} showIcon title={packageFeedback.text} />
                    )}

                    <Table
                      rowKey="id"
                      size="small"
                      tableLayout="fixed"
                      loading={featuresLoading}
                      columns={columns}
                      dataSource={rows}
                      pagination={false}
                      scroll={{ x: 860 }}
                    />
                  </Flex>
                ),
              },
              {
                key: 'network',
                icon: <GlobalOutlined />,
                label: '网络监听',
                children: (
                  <Flex vertical gap={14} style={{ maxWidth: 740 }}>
                    <Text type="secondary">
                      {!network
                        ? '正在读取监听状态…'
                        : !network.managed
                          ? '当前监听由运行环境控制。'
                          : network.applying
                            ? '正在更新监听 · 无需重启'
                            : `当前端口 ${network.port} · IPv4 ${(network.active ?? network.settings).ipv4 ? '对外开启' : '仅本机'} · IPv6 ${(network.active ?? network.settings).ipv6 ? '对外开启' : '仅本机'}`}
                    </Text>

                    <Flex gap={24} wrap>
                      <Space>
                        <Switch
                          checked={netIpv4}
                          disabled={netSaving || !network?.managed}
                          aria-label="IPv4 对外监听"
                          onChange={(checked) => {
                            setNetDirty(true);
                            setNetIpv4(checked);
                          }}
                        />
                        <span>IPv4 对外监听</span>
                      </Space>
                      <Space>
                        <Switch
                          checked={netIpv6}
                          disabled={netSaving || !network?.managed}
                          aria-label="IPv6 对外监听"
                          onChange={(checked) => {
                            setNetDirty(true);
                            setNetIpv6(checked);
                          }}
                        />
                        <span>IPv6 对外监听</span>
                      </Space>
                    </Flex>

                    <Flex align="center" gap={12} wrap>
                      <label htmlFor="network-port-input">
                        <Text>服务端口</Text>
                      </label>
                      <InputNumber
                        id="network-port-input"
                        min={1}
                        max={65535}
                        precision={0}
                        disabled={netSaving || !network?.port_editable}
                        value={netPort}
                        onChange={(value) => {
                          if (typeof value === 'number') {
                            setNetDirty(true);
                            setNetPortEdited(true);
                            setNetPort(value);
                          }
                        }}
                      />
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        修改并保存后，自动重启监听并跳转新端口。
                      </Text>
                    </Flex>

                    <Checkbox
                      checked={netCustom}
                      disabled={netSaving || !network?.managed}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setNetDirty(true);
                        setNetCustom(checked);
                        if (
                          checked
                          && netAddresses.length === 0
                          && network
                          && !network.settings.custom
                        ) {
                          const defaults = network.addresses
                            .filter(
                              (row) =>
                                row.available
                                && ((row.family === 'ipv4' && netIpv4)
                                  || (row.family === 'ipv6' && netIpv6)),
                            )
                            .map((row) => row.address);
                          setNetAddresses(defaults);
                        }
                      }}
                    >
                      自定义监听地址（勾选地址后自动跟随所属网卡 IP 变化）
                    </Checkbox>

                    {netWarning && <Alert type="warning" showIcon title={netWarning} />}

                    {netFeedback && (
                      <Alert
                        type={netFeedback.type}
                        showIcon
                        title={netFeedback.text}
                        description={
                          netFeedback.urls ? (
                            <Space wrap>
                              {netFeedback.urls.map((url) => (
                                <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                                  {url}
                                </a>
                              ))}
                            </Space>
                          ) : undefined
                        }
                      />
                    )}

                    <Space>
                      <Button
                        type="primary"
                        loading={netSaving}
                        disabled={!network?.managed}
                        onClick={() => void handleSaveNetwork()}
                      >
                        保存监听设置
                      </Button>
                      <Button onClick={() => void refreshNetwork(true)}>刷新地址</Button>
                    </Space>

                    {network && (
                      <Flex vertical gap={10}>
                        <Card size="small" title="本机 · 始终保留">
                          <Space wrap>
                            {network.local.map((url) => (
                              <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                                {url}
                              </a>
                            ))}
                          </Space>
                        </Card>

                        {(['ipv4', 'ipv6'] as const).map((fam) => {
                          const list = network.addresses.filter((row) => row.family === fam);
                          const familyEnabled = fam === 'ipv4' ? netIpv4 : netIpv6;
                          return (
                            <Card key={fam} size="small" title={fam.toUpperCase()}>
                              {list.length === 0 ? (
                                <Text type="secondary">未检测到可用地址</Text>
                              ) : (
                                <Flex vertical gap={8}>
                                  {list.map((row) => {
                                    const checked = netCustom
                                      ? netAddresses.includes(row.address)
                                      : row.available && familyEnabled;
                                    return (
                                      <Checkbox
                                        key={row.address}
                                        checked={checked}
                                        disabled={
                                          netSaving
                                          || !network.managed
                                          || !netCustom
                                          || !familyEnabled
                                        }
                                        onChange={(event) => {
                                          setNetDirty(true);
                                          setNetAddresses((prev) =>
                                            event.target.checked
                                              ? [...new Set([...prev, row.address])]
                                              : prev.filter((item) => item !== row.address),
                                          );
                                        }}
                                      >
                                        <Space size={8} wrap>
                                          <a
                                            href={row.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {row.url}
                                          </a>
                                          <Tag
                                            color={row.listening ? 'success' : 'default'}
                                            variant="filled"
                                          >
                                            {row.interface_name ? `${row.interface_name} · ` : ''}
                                            {!row.available
                                              ? '等待网卡恢复'
                                              : row.listening
                                                ? '当前监听'
                                                : '当前未监听'}
                                          </Tag>
                                        </Space>
                                      </Checkbox>
                                    );
                                  })}
                                </Flex>
                              )}
                            </Card>
                          );
                        })}
                      </Flex>
                    )}
                  </Flex>
                ),
              },
              {
                key: 'access',
                icon: <LockOutlined />,
                label: '访问密码',
                children: (
                  <Flex vertical gap={14} style={{ maxWidth: 460 }}>
                    <Text type="secondary" className="ws-prose-pretty">
                      本机和远程访问均需密码登录，登录状态最长保留 7 天。修改后其他设备需重新登录。
                    </Text>

                    {accessStatus?.configured && (
                      <div>
                        <label
                          htmlFor="access-current-password"
                          style={{ display: 'block', marginBottom: 4 }}
                        >
                          <Text strong style={{ fontSize: 13 }}>
                            当前访问密码
                          </Text>
                        </label>
                        <Input.Password
                          id="access-current-password"
                          maxLength={128}
                          autoComplete="current-password"
                          value={currentPassword}
                          onChange={(event) => setCurrentPassword(event.target.value)}
                        />
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="access-new-password"
                        style={{ display: 'block', marginBottom: 4 }}
                      >
                        <Text strong style={{ fontSize: 13 }}>
                          {accessStatus?.configured ? '新访问密码（至少 8 位）' : '访问密码（至少 8 位）'}
                        </Text>
                      </label>
                      <Input.Password
                        id="access-new-password"
                        maxLength={128}
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(event) => setNewPassword(event.target.value)}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="access-confirm-password"
                        style={{ display: 'block', marginBottom: 4 }}
                      >
                        <Text strong style={{ fontSize: 13 }}>
                          确认新密码
                        </Text>
                      </label>
                      <Input.Password
                        id="access-confirm-password"
                        maxLength={128}
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(event) => setConfirmPassword(event.target.value)}
                        onPressEnter={() => void handleSavePassword()}
                      />
                    </div>

                    {accessFeedback && (
                      <Alert type={accessFeedback.type} showIcon title={accessFeedback.text} />
                    )}

                    <Space>
                      <Button
                        type="primary"
                        loading={accessBusy}
                        disabled={accessBusy || accessCooldown > 0}
                        onClick={() => void handleSavePassword()}
                      >
                        {accessCooldown > 0 ? `${accessCooldown} 秒后可重试` : '保存访问密码'}
                      </Button>
                      {accessStatus?.authenticated && (
                        <Button disabled={accessBusy} onClick={() => void handleAccessLogout()}>
                          退出后台登录
                        </Button>
                      )}
                    </Space>
                  </Flex>
                ),
              },
              {
                key: 'updates',
                icon: <CloudDownloadOutlined />,
                label: '版本更新',
                children: (
                  <Flex vertical gap={12} style={{ maxWidth: 640 }}>
                    <Flex align="center" justify="space-between" wrap gap={8}>
                      <Text strong>
                        {updates
                          ? `当前 v${updates.current_version}${updates.release ? ` · 最新 v${updates.release.version}` : ''}`
                          : '正在读取版本信息…'}
                      </Text>
                      <Button
                        icon={<ReloadOutlined />}
                        loading={updatesBusy || Boolean(updates?.checking)}
                        onClick={() => void refreshUpdates(true)}
                      >
                        检查更新
                      </Button>
                    </Flex>

                    {updatesError && <Alert type="error" showIcon title={updatesError} />}
                    {updates?.error && <Alert type="error" showIcon title={updates.error} />}
                    {updates && !updates.error && (
                      <Alert
                        type={updates.available ? 'info' : 'success'}
                        showIcon
                        title={
                          updates.checking
                            ? '正在检查 GitHub 正式发布…'
                            : updates.available && updates.release
                              ? `发现新版本 v${updates.release.version}`
                              : updates.release
                                ? '已是最新正式版本'
                                : '等待自动检查'
                        }
                      />
                    )}

                    {updates?.available && updates.release && (
                      <>
                        <Space wrap>
                          {updates.recommended && (
                            <Button
                              type="primary"
                              icon={<CloudDownloadOutlined />}
                              href={updates.recommended.url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              下载推荐包 · {updates.recommended.name}
                            </Button>
                          )}
                          <Button
                            href={updates.release.url || updates.releases_url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            GitHub 发布页
                          </Button>
                        </Space>
                        {updates.release.notes && (
                          <Paragraph
                            style={{
                              whiteSpace: 'pre-wrap',
                              padding: 12,
                              borderRadius: 6,
                              background: 'var(--theme-raised)',
                              marginBottom: 0,
                            }}
                          >
                            {updates.release.notes}
                          </Paragraph>
                        )}
                      </>
                    )}
                  </Flex>
                ),
              },
            ]}
          />
        </Card>
      </Flex>

      <Modal
        open={deleteTarget !== null}
        title="永久移除活动"
        okText="永久移除"
        cancelText="取消"
        okButtonProps={{
          danger: true,
          loading: featuresWorking,
          disabled: !deleteTarget || deleteConfirmText !== deleteTarget.id,
        }}
        onOk={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!featuresWorking) setDeleteTarget(null);
        }}
      >
        {deleteTarget && (
          <Flex vertical gap={12}>
            <Text strong style={{ fontSize: 15 }}>
              {deleteTarget.title}
            </Text>
            <Alert
              type="error"
              showIcon
              title="此操作会停止该活动的全部任务，清空活动数据并移除活动模块。移除后无法恢复。共享账号及其他功能不受影响。"
            />
            <div>
              <Text style={{ display: 'block', marginBottom: 4 }}>
                请输入 <Text code>{deleteTarget.id}</Text> 确认移除
              </Text>
              <Input
                autoComplete="off"
                spellCheck={false}
                disabled={featuresWorking}
                value={deleteConfirmText}
                onChange={(event) => setDeleteConfirmText(event.target.value)}
                onPressEnter={() => void handleConfirmDelete()}
              />
            </div>
            {deleteError && <Alert type="error" showIcon title={deleteError} />}
          </Flex>
        )}
      </Modal>
    </WorkspaceShell>
  );
}
