import {
  CloseOutlined,
  DesktopOutlined,
  GlobalOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  MoonOutlined,
  SunOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import {
  App,
  Badge,
  Breadcrumb,
  Button,
  ConfigProvider,
  Divider,
  Drawer,
  Flex,
  Grid,
  Layout,
  Popover,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme as antdTheme,
} from 'antd';
import type { ThemeConfig } from 'antd';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { fetchFeatures, fetchNavigationIssues, postAccessLogout } from '../api/shell';
import type { FeatureItem, NavigationIssuesResponse } from '../api/types';
import { getInitialFeatures, getPageContext } from '../core/meta';
import { useThemeContext } from '../core/providers';
import {
  WORKSPACE_EVENTS,
  buildAccountManagerUrl,
  ensureAccountsBroadcast,
  subscribeWindowEvents,
} from './events';
import { useRefreshQueue } from './hooks/useRefreshQueue';
import { useVisibilityPoll } from './hooks/useVisibilityPoll';
import { NavigationMenu } from './NavigationMenu';
import { NetworkEndpoints } from './NetworkEndpoints';
import { ThemeSegmented } from './ThemeSegmented';
import { UpdateNotifier } from './UpdateNotifier';

const { Sider, Header, Content } = Layout;
const { Text } = Typography;
const { useBreakpoint } = Grid;

export interface WorkspaceShellProps {
  title: string;
  parentTitle?: string;
  children: ReactNode;
  onIssuesChange?: (issues: NavigationIssuesResponse) => void;
  onFeaturesChange?: (features: FeatureItem[]) => void;
}

interface ShellOutletRegistration {
  setHeaderMeta: (meta: { title: string; parentTitle?: string }) => void;
  registerCallbacks: (callbacks: {
    onIssuesChange?: (issues: NavigationIssuesResponse) => void;
    onFeaturesChange?: (features: FeatureItem[]) => void;
  }) => () => void;
}

const ShellOutletContext = createContext<ShellOutletRegistration | null>(null);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const ISSUES_CACHE_KEY = 'workspace-nav-issues-cache';
const SIDEBAR_COLLAPSED_KEY = 'workspace-sidebar-collapsed';

function applySidebarDataset(collapsed: boolean): void {
  if (collapsed) {
    document.documentElement.dataset.sidebar = 'collapsed';
  } else {
    delete document.documentElement.dataset.sidebar;
  }
}

function readCachedIssues(): NavigationIssuesResponse | null {
  try {
    const raw = window.sessionStorage.getItem(ISSUES_CACHE_KEY);
    return raw ? (JSON.parse(raw) as NavigationIssuesResponse) : null;
  } catch {
    return null;
  }
}

function writeCachedIssues(value: NavigationIssuesResponse): void {
  try {
    window.sessionStorage.setItem(ISSUES_CACHE_KEY, JSON.stringify(value));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

const SIDEBAR_DARK_THEME: ThemeConfig = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    colorBgContainer: '#101c2d',
    colorBgElevated: '#152338',
    colorText: '#edf3fb',
    colorTextSecondary: '#b4c2d4',
    colorBorder: 'rgba(237, 243, 251, 0.14)',
  },
  components: {
    Segmented: {
      trackBg: '#0e1826',
      trackPadding: 2,
      itemColor: '#9fb2c9',
      itemHoverColor: '#edf3fb',
      itemHoverBg: 'rgba(120, 148, 181, 0.16)',
      itemSelectedBg: '#253852',
      itemSelectedColor: '#edf3fb',
    },
  },
};

export interface PersistentWorkspaceShellProps {
  currentPath: string;
  currentWorkspace: string;
  currentFeature: string;
  defaultTitle: string;
  defaultParentTitle?: string;
  onFeaturesSnapshot?: (features: FeatureItem[]) => void;
  children: ReactNode;
}

export function PersistentWorkspaceShell({
  currentPath,
  currentWorkspace,
  currentFeature,
  defaultTitle,
  defaultParentTitle,
  onFeaturesSnapshot,
  children,
}: PersistentWorkspaceShellProps) {
  const [headerMeta, setHeaderMeta] = useState<{ title: string; parentTitle?: string }>({
    title: defaultTitle,
    parentTitle: defaultParentTitle,
  });
  const pageIssuesCbRef = useRef<((issues: NavigationIssuesResponse) => void) | undefined>(undefined);
  const pageFeaturesCbRef = useRef<((features: FeatureItem[]) => void) | undefined>(undefined);
  const latestIssuesRef = useRef<NavigationIssuesResponse | null>(null);
  const latestFeaturesRef = useRef<FeatureItem[]>([]);
  const onFeaturesSnapshotRef = useRef(onFeaturesSnapshot);
  onFeaturesSnapshotRef.current = onFeaturesSnapshot;

  const handleIssuesChange = useCallback((next: NavigationIssuesResponse) => {
    latestIssuesRef.current = next;
    pageIssuesCbRef.current?.(next);
  }, []);

  const handleFeaturesChange = useCallback((next: FeatureItem[]) => {
    latestFeaturesRef.current = next;
    onFeaturesSnapshotRef.current?.(next);
    pageFeaturesCbRef.current?.(next);
  }, []);

  const registration = useMemo<ShellOutletRegistration>(
    () => ({
      setHeaderMeta: (meta) => {
        setHeaderMeta((prev) =>
          prev.title === meta.title && prev.parentTitle === meta.parentTitle ? prev : meta,
        );
      },
      registerCallbacks: (callbacks) => {
        pageIssuesCbRef.current = callbacks.onIssuesChange;
        pageFeaturesCbRef.current = callbacks.onFeaturesChange;
        if (latestFeaturesRef.current.length > 0) {
          callbacks.onFeaturesChange?.(latestFeaturesRef.current);
        }
        if (latestIssuesRef.current) {
          callbacks.onIssuesChange?.(latestIssuesRef.current);
        }
        return () => {
          if (pageIssuesCbRef.current === callbacks.onIssuesChange) {
            pageIssuesCbRef.current = undefined;
          }
          if (pageFeaturesCbRef.current === callbacks.onFeaturesChange) {
            pageFeaturesCbRef.current = undefined;
          }
        };
      },
    }),
    [],
  );

  return (
    <ShellOutletContext.Provider value={registration}>
      <WorkspaceShellFrame
        title={headerMeta.title}
        parentTitle={headerMeta.parentTitle}
        currentPath={currentPath}
        currentWorkspace={currentWorkspace}
        currentFeature={currentFeature}
        onIssuesChange={handleIssuesChange}
        onFeaturesChange={handleFeaturesChange}
      >
        {children}
      </WorkspaceShellFrame>
    </ShellOutletContext.Provider>
  );
}

interface WorkspaceShellFrameProps extends WorkspaceShellProps {
  currentPath: string;
  currentWorkspace: string;
  currentFeature: string;
}

function WorkspaceShellFrame({
  title,
  parentTitle,
  currentPath,
  currentWorkspace,
  currentFeature,
  children,
  onIssuesChange,
  onFeaturesChange,
}: WorkspaceShellFrameProps) {
  const { message } = App.useApp();
  const { preference: themePreference } = useThemeContext();
  const screens = useBreakpoint();
  const isCompact = screens.md === false;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [siderCollapsed, setSiderCollapsed] = useState<boolean>(
    () => window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1',
  );
  const [features, setFeatures] = useState<FeatureItem[]>(() => getInitialFeatures() ?? []);
  const [issues, setIssues] = useState<NavigationIssuesResponse | null>(() => readCachedIssues());
  const [loggingOut, setLoggingOut] = useState(false);
  const seasonalTimerRef = useRef<number | null>(null);

  useEffect(() => {
    applySidebarDataset(siderCollapsed);
  }, [siderCollapsed]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SIDEBAR_COLLAPSED_KEY) {
        setSiderCollapsed(event.newValue === '1');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const toggleSiderCollapsed = useCallback(() => {
    setSiderCollapsed((prev) => {
      const next = !prev;
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      applySidebarDataset(next);
      return next;
    });
  }, []);

  const onIssuesRef = useRef(onIssuesChange);
  onIssuesRef.current = onIssuesChange;
  const onFeaturesRef = useRef(onFeaturesChange);
  onFeaturesRef.current = onFeaturesChange;
  const currentFeatureRef = useRef(currentFeature);
  currentFeatureRef.current = currentFeature;

  const isLocalHost = LOCAL_HOSTS.has(window.location.hostname);

  const refreshFeatures = useRefreshQueue(async () => {
    try {
      const data = await fetchFeatures();
      const activeFeature = currentFeatureRef.current;
      const current = activeFeature
        ? data.features.find((item) => item.id === activeFeature)
        : undefined;
      if (current && !current.enabled) {
        window.location.reload();
        return;
      }
      setFeatures(data.features);
      onFeaturesRef.current?.(data.features);
    } catch {
      // Retain last confirmed navigation while service reconnects.
    }
  });

  const refreshIssues = useRefreshQueue(async () => {
    if (document.hidden) return;
    try {
      const data = await fetchNavigationIssues();
      setIssues(data);
      writeCachedIssues(data);
      onIssuesRef.current?.(data);
    } catch {
      // Retain last confirmed issue counts.
    }
  });

  useEffect(() => {
    ensureAccountsBroadcast();
    if (features.length === 0) {
      void refreshFeatures();
    } else {
      onFeaturesRef.current?.(features);
    }
    if (issues) {
      onIssuesRef.current?.(issues);
    }
    void refreshIssues();
  }, []); // Run once on mount

  const prevPathRef = useRef(currentPath);
  useEffect(() => {
    if (prevPathRef.current !== currentPath) {
      prevPathRef.current = currentPath;
      setDrawerOpen(false);
      void refreshIssues();
    }
  }, [currentPath, refreshIssues]);

  useEffect(() => {
    if (seasonalTimerRef.current !== null) {
      window.clearTimeout(seasonalTimerRef.current);
      seasonalTimerRef.current = null;
    }
    const remaining = features
      .filter((item) => item.can_delete && item.active && item.end_at && item.server_time)
      .map((item) => Date.parse(item.end_at as string) - Date.parse(item.server_time as string))
      .filter(Number.isFinite);
    if (remaining.length > 0) {
      const delay = Math.min(Math.max(1000, Math.min(...remaining)), 2147483647);
      seasonalTimerRef.current = window.setTimeout(() => {
        void refreshFeatures();
      }, delay);
    }
    return () => {
      if (seasonalTimerRef.current !== null) {
        window.clearTimeout(seasonalTimerRef.current);
      }
    };
  }, [features, refreshFeatures]);

  useEffect(() => {
    const unsubFeatures = subscribeWindowEvents(
      [WORKSPACE_EVENTS.featuresChanged, WORKSPACE_EVENTS.platformsChanged, 'focus'],
      () => void refreshFeatures(),
    );
    const unsubIssues = subscribeWindowEvents(
      [
        WORKSPACE_EVENTS.accountsChanged,
        WORKSPACE_EVENTS.sharedAccountsChanged,
        WORKSPACE_EVENTS.couponRemindersChanged,
        WORKSPACE_EVENTS.memberBenefitsChanged,
        WORKSPACE_EVENTS.netAgeCountsChanged,
        'focus',
      ],
      () => void refreshIssues(),
    );
    const onVisibility = () => {
      if (!document.hidden) void refreshIssues();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsubFeatures();
      unsubIssues();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshFeatures, refreshIssues]);

  useVisibilityPoll(() => {
    void refreshFeatures();
  }, 15000);

  useVisibilityPoll(() => {
    void refreshIssues();
  }, 10000);

  const handleLogout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await postAccessLogout();
      window.location.replace('/access');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '退出失败，请重试。');
      setLoggingOut(false);
    }
  }, [loggingOut, message]);

  const accountIssueCount = issues?.counts?.accounts ?? 0;
  const themeIcon =
    themePreference === 'dark' ? (
      <MoonOutlined />
    ) : themePreference === 'system' ? (
      <DesktopOutlined />
    ) : (
      <SunOutlined />
    );

  const renderSidebarBody = (collapsed = false, onNavigate?: () => void) => {
    const brandBadge = (
      <span
        aria-hidden="true"
        style={{
          width: 28,
          height: 28,
          borderRadius: 7,
          background: 'linear-gradient(135deg, #398cff 0%, #84beff 100%)',
          display: 'inline-grid',
          placeItems: 'center',
          color: '#0f1928',
          fontWeight: 800,
          fontSize: 15,
          flexShrink: 0,
        }}
      >
        灵
      </span>
    );

    const brandLink = (
      <a
        href="/"
        aria-label={collapsed ? '本地工具台首页' : undefined}
        onClick={onNavigate}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'flex-start',
          gap: 10,
          color: '#edf3fb',
          textDecoration: 'none',
          minWidth: 0,
          flex: 1,
        }}
      >
        {brandBadge}
        {!collapsed && (
          <Flex vertical style={{ minWidth: 0 }}>
            <Text strong style={{ color: '#edf3fb', fontSize: 16, lineHeight: '20px' }}>
              本地工具台
            </Text>
            <Text style={{ color: '#91a3bb', fontSize: 11, lineHeight: '15px' }}>账号与任务</Text>
          </Flex>
        )}
      </a>
    );

    return (
      <Flex vertical style={{ height: '100%' }}>
        <Flex
          align="center"
          justify={collapsed ? 'center' : 'space-between'}
          gap={8}
          style={{
            padding: collapsed ? '14px 0 10px' : '14px 12px 10px 16px',
            flexShrink: 0,
          }}
        >
          {collapsed ? (
            <Tooltip title="本地工具台" placement="right">
              {brandLink}
            </Tooltip>
          ) : (
            brandLink
          )}
          {!collapsed && onNavigate && (
            <Button
              size="small"
              type="text"
              icon={<CloseOutlined />}
              aria-label="关闭导航"
              onClick={onNavigate}
              style={{ color: '#91a3bb', flexShrink: 0 }}
            />
          )}
        </Flex>

        <div
          className={collapsed ? 'ws-sider-scroll ws-sider-scroll-collapsed' : 'ws-sider-scroll'}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: collapsed ? 0 : '0 8px',
          }}
        >
          <NavigationMenu
            currentPath={currentPath}
            currentWorkspace={currentWorkspace}
            features={features}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        </div>

        <ConfigProvider theme={SIDEBAR_DARK_THEME}>
          <div
            style={{
              padding: collapsed ? '8px 0 10px' : '8px 12px 10px',
              borderTop: '1px solid var(--ws-sider-border)',
              flexShrink: 0,
            }}
          >
            {collapsed ? (
              <Flex vertical align="center" gap={6}>
                <Popover
                  placement="rightBottom"
                  trigger="click"
                  title="界面主题"
                  content={
                    <div style={{ width: 196 }}>
                      <ThemeSegmented block size="small" />
                    </div>
                  }
                >
                  <Button
                    size="small"
                    type="text"
                    icon={themeIcon}
                    aria-label="切换界面主题"
                    title="界面主题"
                    style={{ color: '#b4c2d4' }}
                  />
                </Popover>
                <Popover
                  placement="rightBottom"
                  trigger="click"
                  title="访问地址与服务状态"
                  content={
                    <div style={{ width: 216 }}>
                      <Flex vertical gap={6}>
                        <NetworkEndpoints />
                        <Divider style={{ margin: '2px 0', borderColor: 'var(--ws-sider-border)' }} />
                        <Flex align="center" justify="space-between" gap={8}>
                          <Text style={{ fontSize: 11, color: '#edf3fb' }} className="ws-clamp-1">
                            {window.location.host}
                          </Text>
                          <Text style={{ fontSize: 11, color: '#91a3bb', flexShrink: 0 }}>
                            {isLocalHost ? '本机运行' : '远程访问'}
                          </Text>
                        </Flex>
                      </Flex>
                    </div>
                  }
                >
                  <Button
                    size="small"
                    type="text"
                    icon={<GlobalOutlined />}
                    aria-label="访问地址与服务状态"
                    title="访问地址与服务状态"
                    style={{ color: '#b4c2d4' }}
                  />
                </Popover>
                <Tooltip title="退出" placement="right">
                  <Button
                    size="small"
                    type="text"
                    loading={loggingOut}
                    icon={<LogoutOutlined />}
                    aria-label="退出"
                    onClick={() => void handleLogout()}
                    style={{ color: '#b4c2d4' }}
                  />
                </Tooltip>
              </Flex>
            ) : (
              <Flex vertical gap={6}>
                <ThemeSegmented block size="small" />
                <NetworkEndpoints />
                <Divider style={{ margin: '2px 0', borderColor: 'var(--ws-sider-border)' }} />
                <Flex align="center" justify="space-between" gap={8}>
                  <Flex vertical style={{ minWidth: 0 }}>
                    <Text style={{ fontSize: 11, color: '#edf3fb', lineHeight: '15px' }} className="ws-clamp-1">
                      {window.location.host}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#91a3bb', lineHeight: '14px' }}>
                      {isLocalHost ? '本机运行' : '远程访问'}
                    </Text>
                  </Flex>
                  <Button
                    size="small"
                    type="text"
                    loading={loggingOut}
                    icon={<LogoutOutlined />}
                    onClick={() => void handleLogout()}
                    style={{ color: '#b4c2d4', flexShrink: 0 }}
                  >
                    退出
                  </Button>
                </Flex>
              </Flex>
            )}
          </div>
        </ConfigProvider>
      </Flex>
    );
  };

  const breadcrumbItems = isCompact
    ? [...(parentTitle ? [{ title: parentTitle }] : []), { title }]
    : [
        { title: <a href="/">工作空间</a> },
        ...(parentTitle ? [{ title: parentTitle }] : []),
        { title },
      ];

  return (
    <Layout hasSider={!isCompact} style={{ minHeight: '100dvh' }}>
      {!isCompact && (
        <Sider
          width={224}
          collapsedWidth={64}
          collapsible
          collapsed={siderCollapsed}
          trigger={null}
          theme="dark"
          style={{
            position: 'sticky',
            top: 0,
            height: '100dvh',
            overflow: 'hidden',
          }}
        >
          {renderSidebarBody(siderCollapsed)}
        </Sider>
      )}

      {isCompact && (
        <Drawer
          placement="left"
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          size={248}
          closable={false}
          styles={{
            body: { padding: 0, background: 'var(--ws-sider-bg)' },
          }}
        >
          {renderSidebarBody(false, () => setDrawerOpen(false))}
        </Drawer>
      )}

      <Layout style={{ minWidth: 0 }}>
        <Header
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 20,
            padding: isCompact ? '0 16px 0 12px' : '0 24px 0 14px',
            borderBottom: '1px solid var(--ws-line)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <Flex align="center" gap={8} style={{ minWidth: 0, flex: 1, overflow: 'hidden' }}>
            {isCompact ? (
              <Button
                type="text"
                icon={<MenuOutlined />}
                aria-label="展开导航"
                onClick={() => setDrawerOpen(true)}
                style={{ flexShrink: 0 }}
              />
            ) : (
              <Tooltip title={siderCollapsed ? '展开侧边栏' : '收起侧边栏'}>
                <Button
                  type="text"
                  icon={siderCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                  aria-label={siderCollapsed ? '展开侧边栏' : '收起侧边栏'}
                  aria-expanded={!siderCollapsed}
                  onClick={toggleSiderCollapsed}
                  style={{ flexShrink: 0 }}
                />
              </Tooltip>
            )}
            <Breadcrumb items={breadcrumbItems} style={{ minWidth: 0 }} />
          </Flex>

          <Space size={8} style={{ flexShrink: 0 }}>
            {!isCompact && (
              <Tag color="success" variant="filled" style={{ marginInlineEnd: 0 }}>
                {isLocalHost ? '本地运行' : '远程已鉴权'}
              </Tag>
            )}
            <UpdateNotifier />
            <Badge
              count={accountIssueCount}
              size="small"
              color="#df6168"
              offset={[-2, 2]}
              className="tabular-nums"
            >
              <Button icon={<TeamOutlined />} href={buildAccountManagerUrl()}>
                {isCompact ? '账号' : '共享账号'}
              </Button>
            </Badge>
          </Space>
        </Header>

        <Content style={{ minWidth: 0 }}>
          <div className="ws-page-container">{children}</div>
        </Content>
      </Layout>
    </Layout>
  );
}

export function WorkspaceShell({
  title,
  parentTitle,
  children,
  onIssuesChange,
  onFeaturesChange,
}: WorkspaceShellProps) {
  const outlet = useContext(ShellOutletContext);
  const onIssuesRef = useRef(onIssuesChange);
  onIssuesRef.current = onIssuesChange;
  const onFeaturesRef = useRef(onFeaturesChange);
  onFeaturesRef.current = onFeaturesChange;

  useLayoutEffect(() => {
    outlet?.setHeaderMeta({ title, parentTitle });
  }, [outlet, title, parentTitle]);

  useEffect(() => {
    if (!outlet) return undefined;
    return outlet.registerCallbacks({
      onIssuesChange: (next) => onIssuesRef.current?.(next),
      onFeaturesChange: (next) => onFeaturesRef.current?.(next),
    });
  }, [outlet]);

  if (outlet) {
    return <>{children}</>;
  }

  const pageContext = getPageContext();
  return (
    <WorkspaceShellFrame
      title={title}
      parentTitle={parentTitle}
      currentPath={window.location.pathname}
      currentWorkspace={pageContext.workspace}
      currentFeature={pageContext.feature}
      onIssuesChange={onIssuesChange}
      onFeaturesChange={onFeaturesChange}
    >
      {children}
    </WorkspaceShellFrame>
  );
}
