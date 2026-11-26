import { ExclamationCircleOutlined, SearchOutlined, UserOutlined } from '@ant-design/icons';
import { Badge, Button, Card, Empty, Flex, Grid, Input, Select, Typography } from 'antd';
import { useMemo, useState } from 'react';
import { buildAccountManagerUrl } from '../shell/events';
import { AccountStatusTag } from './StatusBadge';

const { Text } = Typography;
const { useBreakpoint } = Grid;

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
            style={{ flex: 1, minWidth: 180 }}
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
          <span>
            {title}{' '}
            <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
              ({items.length})
            </Text>
          </span>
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
            prefix={<SearchOutlined />}
            placeholder="搜索账号或尾号"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}

        <Flex vertical gap={4} style={{ maxHeight: 'calc(100dvh - 220px)', overflowY: 'auto' }}>
          {allowAll && (
            <Button
              type={selectedId === '' ? 'primary' : 'text'}
              variant={selectedId === '' ? 'filled' : 'text'}
              color={selectedId === '' ? 'primary' : 'default'}
              block
              onClick={() => onSelect('')}
              style={{ justifyContent: 'space-between', height: 'auto', padding: '7px 10px' }}
            >
              <span>{allLabel}</span>
              {allCount !== undefined && (
                <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                  {allCount}
                </Text>
              )}
            </Button>
          )}

          {filtered.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
          ) : (
            filtered.map((item) => {
              const selected = selectedId === item.id;
              const needsLogin = item.status === 'login_required' || item.status === 'missing';
              return (
                <Button
                  key={item.id}
                  type={selected ? 'primary' : 'text'}
                  variant={selected ? 'filled' : 'text'}
                  color={selected ? 'primary' : 'default'}
                  block
                  onClick={() => onSelect(item.id)}
                  style={{
                    height: 'auto',
                    padding: '7px 10px',
                    textAlign: 'left',
                    justifyContent: 'space-between',
                  }}
                >
                  <Flex align="center" gap={8} style={{ minWidth: 0, flex: 1 }}>
                    {needsLogin ? (
                      <ExclamationCircleOutlined style={{ color: '#df6168', flexShrink: 0 }} />
                    ) : (
                      <UserOutlined style={{ opacity: 0.65, flexShrink: 0 }} />
                    )}
                    <Flex vertical style={{ minWidth: 0, flex: 1 }}>
                      <Text strong={selected} className="ws-clamp-1" style={{ fontSize: 13 }}>
                        {item.name}
                      </Text>
                      {item.phoneMasked && item.phoneMasked !== item.name && (
                        <Text type="secondary" className="tabular-nums" style={{ fontSize: 11 }}>
                          {item.phoneMasked}
                        </Text>
                      )}
                      {needsLogin && (
                        <div style={{ marginTop: 2 }}>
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
                          ? '#df6168'
                          : item.badgeTone === 'success'
                            ? '#0eae79'
                            : '#1764ff'
                      }
                    />
                  )}
                </Button>
              );
            })
          )}
        </Flex>
      </Flex>
    </Card>
  );
}
