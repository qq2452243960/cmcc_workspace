import {
  AppstoreOutlined,
  ExclamationCircleOutlined,
  MobileOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { Badge, Button, Card, Empty, Flex, Grid, Input, Select, Tag, Typography, theme as antdTheme } from 'antd';
import { useMemo, useState } from 'react';
import { buildAccountManagerUrl } from '../shell/events';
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
  const isCompact = screens.lg === false;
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
      <Card size="small">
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
      </Card>
    );
  }

  return (
    <Card
      size="small"
      className="ws-account-rail-card"
      title={
        <Flex align="center" justify="space-between" gap={8}>
          <Flex align="center" gap={6}>
            <span>{title}</span>
            <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
              {items.length}
            </Tag>
          </Flex>
          <Button size="small" type="link" href={buildAccountManagerUrl()} style={{ paddingInline: 0 }}>
            管理
          </Button>
        </Flex>
      }
      styles={{ body: { padding: 10 } }}
    >
      <Flex vertical gap={8}>
        {searchable && items.length > 4 && (
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
            placeholder="搜索账号或尾号"
            aria-label="搜索账号或尾号"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}

        <div
          className="ws-scroll-area ws-scroll-shadows"
          style={{ maxHeight: 'calc(100dvh - 220px)', overflowY: 'auto' }}
        >
          <Flex vertical gap={4}>
            {allowAll && (
              <button
                type="button"
                className="ws-rail-item"
                data-selected={selectedId === ''}
                aria-current={selectedId === '' ? 'true' : undefined}
                onClick={() => onSelect('')}
              >
                <Flex align="center" gap={8} style={{ minWidth: 0, flex: 1 }}>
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
                  <Text strong={selectedId === ''} style={{ fontSize: 13 }}>
                    {allLabel}
                  </Text>
                </Flex>
                {allCount !== undefined && (
                  <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                    {allCount}
                  </Tag>
                )}
              </button>
            )}

            {filtered.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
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
                    <Flex align="center" gap={8} style={{ minWidth: 0, flex: 1 }}>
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
                      <Flex vertical style={{ minWidth: 0, flex: 1 }}>
                        <Text strong={selected} className="ws-clamp-1" style={{ fontSize: 13, lineHeight: 1.35 }}>
                          {item.name}
                        </Text>
                        {item.phoneMasked && item.phoneMasked !== item.name && (
                          <Text
                            type="secondary"
                            className="tabular-nums"
                            style={{ fontSize: 11, lineHeight: 1.35 }}
                          >
                            {item.phoneMasked}
                          </Text>
                        )}
                        {needsLogin && (
                          <div style={{ marginTop: 3 }}>
                            <AccountStatusTag status={item.status} />
                          </div>
                        )}
                      </Flex>
                    </Flex>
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
          </Flex>
        </div>
      </Flex>
    </Card>
  );
}
