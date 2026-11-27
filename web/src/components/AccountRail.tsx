import {
  AppstoreOutlined,
  ExclamationCircleOutlined,
  MobileOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { Badge, Button, Flex, Grid, Input, Select, Tag, Typography, theme as antdTheme } from 'antd';
import { useMemo, useState } from 'react';
import { buildAccountManagerUrl } from '../core/events';
import { AccountStatusTag } from './StatusBadge';

const { Text } = Typography;
const { useBreakpoint } = Grid;

function getPhoneTail(phoneMasked?: string): string {
  const match = (phoneMasked ?? '').match(/(\d{2})$/);
  return match ? match[1]! : '';
}

export interface AccountRailItem {
  id: string;
  name: string;
  phoneMasked?: string;
  status: string;
  badgeCount?: number;
  badgeTone?: 'default' | 'error' | 'success';
  subtitle?: string;
}

export interface AccountRailProps {
  title?: string;
  items: AccountRailItem[];
  selectedId: string;
  onSelect: (id: string) => void;
  allowAll?: boolean;
  allLabel?: string;
  allCount?: number;
  searchable?: boolean;
  emptyText?: string;
}

export function AccountRail({
  title = '共享账号',
  items,
  selectedId,
  onSelect,
  allowAll = false,
  allLabel = '全部账号',
  allCount,
  searchable = true,
  emptyText = '暂无共享账号',
}: AccountRailProps) {
  const { token } = antdTheme.useToken();
  const screens = useBreakpoint();
  const isCompact = screens.sm === false;
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      `${item.name} ${item.phoneMasked ?? ''} ${item.subtitle ?? ''}`
        .toLocaleLowerCase()
        .includes(needle),
    );
  }, [items, query]);

  if (isCompact) {
    const options = [
      ...(allowAll
        ? [{ value: '', label: `${allLabel}${allCount !== undefined ? ` (${allCount})` : ''}` }]
        : []),
      ...items.map((item) => ({
        value: item.id,
        label: `${item.name}${item.phoneMasked && item.phoneMasked !== item.name ? ` · ${item.phoneMasked}` : ''}${item.badgeCount ? ` (${item.badgeCount})` : ''}`,
      })),
    ];
    return (
      <div className="ws-account-bar-sticky">
        <div className="ws-account-bar-card ws-account-bar-card-compact">
          <Flex align="center" gap={8} wrap>
            <Text strong style={{ flexShrink: 0 }}>
              {title}
            </Text>
            <Select
              aria-label={title}
              style={{ flex: 1, minWidth: 110 }}
              value={selectedId}
              onChange={onSelect}
              options={options}
              showSearch={{ optionFilterProp: 'label' }}
              placeholder={emptyText}
            />
            <Button size="small" href={buildAccountManagerUrl()}>
              管理
            </Button>
          </Flex>
        </div>
      </div>
    );
  }

  return (
    <div className="ws-account-bar-sticky">
      <div className="ws-account-bar-card">
        <div className="ws-account-bar">
          <div className="ws-account-bar-lead">
            <Text strong style={{ fontSize: 13 }} className="ws-nowrap">
              {title}
            </Text>
            <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
              {items.length}
            </Tag>
          </div>

          <span className="ws-account-bar-sep" aria-hidden="true" />

          <div
            className="ws-account-strip ws-scroll-area"
            role="group"
            aria-label={title}
          >
            {allowAll && (
              <button
                type="button"
                className="ws-rail-item"
                data-selected={selectedId === ''}
                aria-current={selectedId === '' ? 'true' : undefined}
                onClick={() => onSelect('')}
              >
                <span
                  aria-hidden="true"
                  className="ws-rail-avatar"
                  style={{
                    background:
                      selectedId === '' ? token.colorPrimaryBg : token.colorFillTertiary,
                    color:
                      selectedId === '' ? token.colorPrimary : token.colorTextSecondary,
                  }}
                >
                  <AppstoreOutlined />
                </span>
                <span className="ws-rail-name">{allLabel}</span>
                {allCount !== undefined && (
                  <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                    {allCount}
                  </Tag>
                )}
              </button>
            )}

            {filtered.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12, paddingInline: 4 }}>
                {emptyText}
              </Text>
            ) : (
              filtered.map((item) => {
                const selected = selectedId === item.id;
                const needsLogin = item.status === 'login_required' || item.status === 'missing';
                const isActive = item.status === 'active';
                const tail = getPhoneTail(item.phoneMasked);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="ws-rail-item"
                    data-selected={selected}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelect(item.id)}
                  >
                    <span
                      aria-hidden="true"
                      className="ws-rail-avatar tabular-nums"
                      style={{
                        background: needsLogin
                          ? token.colorErrorBg
                          : selected
                            ? token.colorPrimaryBg
                            : isActive
                              ? token.colorSuccessBg
                              : token.colorWarningBg,
                        color: needsLogin
                          ? token.colorError
                          : selected
                            ? token.colorPrimary
                            : isActive
                              ? token.colorSuccess
                              : token.colorWarning,
                      }}
                    >
                      {needsLogin ? <ExclamationCircleOutlined /> : tail || <MobileOutlined />}
                    </span>
                    <span className="ws-rail-text">
                      <span className="ws-rail-name">{item.name}</span>
                      {item.phoneMasked && item.phoneMasked !== item.name && (
                        <span className="ws-rail-phone tabular-nums">{item.phoneMasked}</span>
                      )}
                    </span>
                    {needsLogin && <AccountStatusTag status={item.status} />}
                    {item.badgeCount !== undefined && item.badgeCount > 0 && (
                      <Badge
                        count={item.badgeCount}
                        size="small"
                        className="tabular-nums"
                        color={
                          item.badgeTone === 'error'
                            ? '#dc4c58'
                            : item.badgeTone === 'success'
                              ? '#0ea371'
                              : '#1764ff'
                        }
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>

          <div className="ws-account-bar-tools">
            {searchable && items.length > 5 && (
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
                placeholder="搜索账号"
                aria-label="搜索账号或尾号"
                style={{ width: 140 }}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
            <Button size="small" type="link" href={buildAccountManagerUrl()} style={{ paddingInline: 4 }}>
              管理
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
