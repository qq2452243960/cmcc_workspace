import {
  CheckOutlined,
  CopyOutlined,
  DownOutlined,
  ReloadOutlined,
  RightOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Button, Flex, Tooltip, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { fetchNetworkStatus } from '../api/shell';
import type { NetworkSidebarSnapshot, NetworkStatus } from '../api/types';
import { apiRequest, copyToClipboard } from '../core/http';
import { getInitialNetwork } from '../core/meta';
import { useVisibilityPoll } from './hooks/useVisibilityPoll';

const { Text, Link } = Typography;
const NETWORK_CACHE_KEY = 'workspace-network-cache';

function readCachedNetwork(): NetworkSidebarSnapshot | null {
  try {
    const raw = window.sessionStorage.getItem(NETWORK_CACHE_KEY);
    return raw ? (JSON.parse(raw) as NetworkSidebarSnapshot) : null;
  } catch {
    return null;
  }
}

function writeCachedNetwork(value: NetworkSidebarSnapshot): void {
  try {
    window.sessionStorage.setItem(NETWORK_CACHE_KEY, JSON.stringify(value));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

interface EndpointRow {
  family: 'IPv4' | 'IPv6';
  url: string;
}

export function NetworkEndpoints() {
  const [snapshot, setSnapshot] = useState<NetworkSidebarSnapshot | null>(() => {
    const initial = getInitialNetwork();
    if (initial) {
      writeCachedNetwork(initial);
      return initial;
    }
    return readCachedNetwork();
  });
  const [copiedUrl, setCopiedUrl] = useState('');
  const [showExtra, setShowExtra] = useState(false);

  const refresh = useCallback(async (force = false) => {
    try {
      const data = force
        ? await apiRequest<NetworkStatus>('/api/network/status?refresh=1')
        : await fetchNetworkStatus();
      const next: NetworkSidebarSnapshot = {
        active: data.active ?? data.settings,
        listening: data.listening,
      };
      setSnapshot(next);
      writeCachedNetwork(next);
    } catch {
      // Retain last confirmed addresses while local service reconnects.
    }
  }, []);

  useEffect(() => {
    if (!getInitialNetwork()) {
      void refresh();
    }
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  useVisibilityPoll(() => {
    void refresh();
  }, 15000);

  const handleCopy = async (url: string) => {
    const ok = await copyToClipboard(url);
    if (ok) {
      setCopiedUrl(url);
      window.setTimeout(() => {
        setCopiedUrl((current) => (current === url ? '' : current));
      }, 1800);
    }
  };

  const active = snapshot?.active ?? snapshot?.settings;
  const families: Array<{ key: 'ipv4' | 'ipv6'; label: 'IPv4' | 'IPv6' }> = [
    { key: 'ipv4', label: 'IPv4' },
    { key: 'ipv6', label: 'IPv6' },
  ];

  const primaryRows: Array<{ label: 'IPv4' | 'IPv6'; url?: string; note?: string }> = [];
  const extraRows: EndpointRow[] = [];

  for (const { key, label } of families) {
    const urls = snapshot?.listening?.[key] ?? [];
    if (urls.length > 0) {
      primaryRows.push({ label, url: urls[0] });
      for (const extra of urls.slice(1)) {
        extraRows.push({ family: label, url: extra });
      }
    } else {
      const note = !snapshot ? '正在读取…' : active?.[key] ? '暂无可用地址' : '未开启';
      primaryRows.push({ label, note });
    }
  }

  const renderEndpoint = (label: string, url: string) => {
    const display = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
    const copied = copiedUrl === url;
    return (
      <Flex key={url} align="center" justify="space-between" gap={6} style={{ minHeight: 24 }}>
        <Flex align="center" gap={6} style={{ minWidth: 0, flex: 1 }}>
          <Text
            style={{
              fontSize: 11,
              color: 'var(--ws-sider-muted)',
              lineHeight: 1.45,
              flexShrink: 0,
              width: 28,
            }}
          >
            {label}
          </Text>
          <Tooltip title={url}>
            <Link
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="ws-clamp-1 tabular-nums"
              style={{ fontSize: 11.5, color: '#adc8e8', lineHeight: 1.45, minWidth: 0, flex: 1 }}
            >
              {display}
            </Link>
          </Tooltip>
        </Flex>
        <Tooltip title={copied ? '已复制' : `复制 ${label} 地址`}>
          <Button
            size="small"
            type="text"
            aria-label={`复制 ${label} 访问地址`}
            icon={copied ? <CheckOutlined /> : <CopyOutlined />}
            onClick={() => void handleCopy(url)}
            style={{
              color: copied ? '#47c998' : '#b4c4d8',
              flexShrink: 0,
              minWidth: 24,
              minHeight: 24,
              padding: 0,
            }}
          />
        </Tooltip>
      </Flex>
    );
  };

  return (
    <Flex vertical gap={3} style={{ width: '100%' }}>
      {primaryRows.map((row) =>
        row.url ? (
          renderEndpoint(row.label, row.url)
        ) : (
          <Flex key={row.label} align="center" gap={6} style={{ minHeight: 20 }}>
            <Text style={{ fontSize: 11, color: '#91a3bb', lineHeight: '16px', width: 28, flexShrink: 0 }}>
              {row.label}
            </Text>
            <Text style={{ fontSize: 11, color: '#6f849f', lineHeight: '16px' }}>{row.note}</Text>
          </Flex>
        ),
      )}

      {showExtra && extraRows.length > 0 && (
        <Flex
          vertical
          gap={2}
          style={{
            padding: '4px 0 2px 6px',
            borderLeft: '2px solid rgba(237, 243, 251, 0.12)',
            marginTop: 2,
          }}
        >
          {extraRows.map((item) => renderEndpoint(item.family, item.url))}
        </Flex>
      )}

      <Flex align="center" justify="space-between" gap={8} style={{ marginTop: 2 }}>
        {extraRows.length > 0 ? (
          <button
            type="button"
            aria-expanded={showExtra}
            onClick={() => setShowExtra((prev) => !prev)}
            style={{
              background: 'none',
              border: 0,
              padding: 0,
              color: '#91a3bb',
              fontSize: 11,
              lineHeight: '18px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              cursor: 'pointer',
            }}
          >
            {showExtra ? (
              <DownOutlined style={{ fontSize: 9 }} />
            ) : (
              <RightOutlined style={{ fontSize: 9 }} />
            )}
            <span>其他地址 · {extraRows.length}</span>
          </button>
        ) : (
          <span />
        )}

        <Flex align="center" gap={6}>
          <Tooltip title="刷新访问地址">
            <Button
              size="small"
              type="text"
              aria-label="刷新访问地址"
              icon={<ReloadOutlined style={{ fontSize: 11 }} />}
              onClick={() => void refresh(true)}
              style={{
                color: '#91a3bb',
                flexShrink: 0,
                minWidth: 20,
                minHeight: 20,
                padding: 0,
              }}
            />
          </Tooltip>
          <Link
            href="/platforms#network-settings-form"
            style={{
              fontSize: 11,
              lineHeight: '18px',
              color: '#91a3bb',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <SettingOutlined /> 监听设置
          </Link>
        </Flex>
      </Flex>
    </Flex>
  );
}
