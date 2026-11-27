import {
  AppstoreOutlined,
  CloudDownloadOutlined,
  GlobalOutlined,
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { Button, Card, Flex, Tabs, Typography, theme as antdTheme } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { getPageContext } from '../../core/meta';
import { useVisibilityPoll } from '../../shell/hooks/useVisibilityPoll';
import { WorkspaceShell } from '../../shell/WorkspaceShell';
import { PlatformAccessTab, usePlatformAccess } from './PlatformAccessTab';
import { PlatformFeaturesTab } from './PlatformFeaturesTab';
import { PlatformNetworkTab } from './PlatformNetworkTab';
import { PlatformUpdatesTab, usePlatformUpdates } from './PlatformUpdatesTab';
import { usePlatformNetwork } from './usePlatformNetwork';
import { usePlatformsFeatures } from './usePlatformsFeatures';

const { Text, Title } = Typography;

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
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const features = usePlatformsFeatures();
  const networkState = usePlatformNetwork();
  const access = usePlatformAccess();
  const updatesState = usePlatformUpdates();

  const { refreshPlatforms, activePlatformCount, enabledPlatformCount } = features;
  const { network, netSaving, refreshNetwork } = networkState;
  const { accessStatus, refreshAccess } = access;
  const { updates, refreshUpdates } = updatesState;

  const managePackages =
    pageContext.managePackages !== undefined
      ? Boolean(pageContext.managePackages)
      : Boolean(accessStatus?.local);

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
                  <PlatformFeaturesTab features={features} managePackages={managePackages} />
                ),
              },
              {
                key: 'network',
                icon: <GlobalOutlined />,
                label: '网络监听',
                children: <PlatformNetworkTab networkState={networkState} />,
              },
              {
                key: 'access',
                icon: <LockOutlined />,
                label: '访问密码',
                children: <PlatformAccessTab access={access} />,
              },
              {
                key: 'updates',
                icon: <CloudDownloadOutlined />,
                label: '版本更新',
                children: <PlatformUpdatesTab updatesState={updatesState} />,
              },
            ]}
          />
        </Card>
      </Flex>
    </WorkspaceShell>
  );
}
