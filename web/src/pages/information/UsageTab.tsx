import { InfoCircleOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Empty,
  Flex,
  Popover,
  Progress,
  Row,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { useState } from 'react';
import type { UsageGroup, UsageItem, UsageResponse } from '../../api/information';
import type { AccountPublic } from '../../api/types';
import { openAccountManager } from '../../shell/events';

const { Text } = Typography;

const FLOW_ORDER = ['国内通用流量', '定向流量', '国内其他流量', 'WLAN流量'];
const LOGIN_REQUIRED_CODES = new Set([
  'APP_LOGIN_REQUIRED',
  'APP_SESSION_EXPIRED',
  'BILL_LOGIN_REQUIRED',
  'BILLS_LOGIN_REQUIRED',
  'USAGE_LOGIN_REQUIRED',
  'SERVICES_LOGIN_REQUIRED',
]);

function formatAmount(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

function formatBeijingTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

function renderQuantity(
  item: UsageItem,
  field: 'total' | 'used' | 'remaining',
  raw = false,
) {
  const display = raw ? undefined : item.display?.[field];
  const label =
    item.unlimited && (field === 'total' || field === 'remaining')
      ? '不限量'
      : formatAmount(display?.value ?? item[field]);
  const unit = label !== '不限量' && label !== '—' ? (display?.unit ?? item.unit ?? '') : '';
  const node = (
    <span className="tabular-nums">
      <strong>{label}</strong>
      {unit ? <Text type="secondary" style={{ fontSize: 12, marginInlineStart: 2 }}>{unit}</Text> : null}
    </span>
  );
  if (display && label !== '不限量' && label !== '—') {
    return (
      <Tooltip title={`原始值：${formatAmount(item[field])} ${item.unit ?? ''}`.trim()}>
        {node}
      </Tooltip>
    );
  }
  return node;
}

function hasAmounts(item: UsageItem): boolean {
  return Boolean(
    item.unlimited
      || (['total', 'used', 'remaining'] as const).some(
        (field) => item[field] !== null && item[field] !== undefined && item[field] !== '',
      ),
  );
}

function UsageDetailItem({
  item,
  inherited,
}: {
  item: UsageItem;
  inherited: { scope?: string; start_at?: string; end_at?: string; description?: string };
}) {
  const [showRaw, setShowRaw] = useState(false);
  const children = item.children ?? [];
  const onlyChild = children.length === 1 ? children[0] : undefined;
  const collapsed = Boolean(
    !hasAmounts(item) && onlyChild && !(onlyChild.children?.length) && hasAmounts(onlyChild),
  );
  const resource: UsageItem = collapsed && onlyChild ? onlyChild : item;
  const resourceName = resource !== item && resource.name !== item.name ? resource.name : '';
  const showScope = item.scope && item.scope !== inherited.scope;
  const showDates =
    (item.start_at || item.end_at)
    && (item.start_at !== inherited.start_at || item.end_at !== inherited.end_at);
  const showDesc = item.description && item.description !== inherited.description;

  return (
    <div
      style={{
        padding: '8px 10px',
        borderRadius: 6,
        background: 'var(--theme-raised)',
        border: '1px solid var(--ws-line)',
      }}
    >
      <Flex align="center" justify="space-between" gap={8} wrap>
        <Text strong style={{ fontSize: 13 }}>
          {item.name}
        </Text>
        {resource.display && (
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 0, height: 'auto', fontSize: 12 }}
            onClick={() => setShowRaw((prev) => !prev)}
          >
            {showRaw ? '换算值' : '查看原始用量'}
          </Button>
        )}
      </Flex>

      {hasAmounts(resource) && (
        <Flex gap={16} wrap style={{ marginTop: 4, fontSize: 12 }}>
          <span>
            <Text type="secondary">已用 </Text>
            {renderQuantity(resource, 'used', showRaw)}
          </span>
          {!resource.used_only && (
            <>
              <span>
                <Text type="secondary">剩余 </Text>
                {renderQuantity(resource, 'remaining', showRaw)}
              </span>
              <span>
                <Text type="secondary">总量 </Text>
                {renderQuantity(resource, 'total', showRaw)}
              </span>
            </>
          )}
        </Flex>
      )}

      {resource.remaining_percent !== null && resource.remaining_percent !== undefined && (
        <Progress
          percent={Number(resource.remaining_percent)}
          size="small"
          showInfo={false}
          style={{ marginTop: 4, marginBottom: 0 }}
        />
      )}

      {(showScope || showDates || resourceName || showDesc) && (
        <Flex vertical gap={2} style={{ marginTop: 4, fontSize: 12 }}>
          {showScope && <Text type="secondary">适用范围：{item.scope}</Text>}
          {showDates && (
            <Text type="secondary">
              有效期：{item.start_at || '—'} 至 {item.end_at || '—'}
            </Text>
          )}
          {resourceName && <Text type="secondary">资源名称：{resourceName}</Text>}
          {showDesc && <Text type="secondary">{item.description}</Text>}
        </Flex>
      )}

      {!collapsed && children.length > 0 && (
        <Flex vertical gap={6} style={{ marginTop: 8 }}>
          {children.map((child, idx) => (
            <UsageDetailItem
              key={`${child.name}-${idx}`}
              item={child}
              inherited={{ ...inherited, ...item }}
            />
          ))}
        </Flex>
      )}
    </div>
  );
}

function UsageGroupBody({ group }: { group: UsageGroup }) {
  const shared: { scope?: string; start_at?: string; end_at?: string } = {};
  const first = group.items[0];
  if (group.items.length > 1 && first) {
    if (first.scope && group.items.every((item) => item.scope === first.scope)) {
      shared.scope = first.scope;
    }
    if (
      (first.start_at || first.end_at)
      && group.items.every(
        (item) => item.start_at === first.start_at && item.end_at === first.end_at,
      )
    ) {
      shared.start_at = first.start_at;
      shared.end_at = first.end_at;
    }
  }

  return (
    <Flex vertical gap={8}>
      {(shared.scope && shared.scope !== group.name) || shared.start_at || shared.end_at ? (
        <Flex gap={12} wrap style={{ fontSize: 12 }}>
          {shared.scope && shared.scope !== group.name && (
            <Text type="secondary">适用范围：{shared.scope}</Text>
          )}
          {(shared.start_at || shared.end_at) && (
            <Text type="secondary">
              有效期：{shared.start_at || '—'} 至 {shared.end_at || '—'}
            </Text>
          )}
        </Flex>
      ) : null}
      {group.items.map((item, idx) => (
        <UsageDetailItem key={`${item.name}-${idx}`} item={item} inherited={shared} />
      ))}
    </Flex>
  );
}

function PlanPopoverContent({ items }: { items: UsageItem[] }) {
  const renderPlanNode = (item: UsageItem, idx: number) => (
    <div key={`${item.name}-${idx}`} style={{ marginBottom: 8 }}>
      <Flex justify="space-between" gap={12}>
        <Text strong style={{ fontSize: 13 }}>
          {item.name}
        </Text>
        {(item.unlimited || (item.total !== null && item.total !== undefined && item.total !== '')) &&
          renderQuantity(item, 'total')}
      </Flex>
      {item.description && item.description !== item.name && (
        <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
          {item.description}
        </Text>
      )}
      {item.children && item.children.length > 0 && (
        <div style={{ paddingInlineStart: 12, marginTop: 4 }}>
          {item.children.map((child, childIdx) => renderPlanNode(child, childIdx))}
        </div>
      )}
    </div>
  );

  return <div style={{ maxWidth: 360, maxHeight: 360, overflowY: 'auto' }}>{items.map(renderPlanNode)}</div>;
}

export interface UsageTabProps {
  selectedAccount?: AccountPublic;
  usage: UsageResponse | null;
  loading: boolean;
  refreshingAccounts: boolean;
  errorMessage: string;
  errorCode: string;
}

export function UsageTab({
  selectedAccount,
  usage,
  loading,
  refreshingAccounts,
  errorMessage,
  errorCode,
}: UsageTabProps) {
  const needsLogin = Boolean(
    selectedAccount
      && (LOGIN_REQUIRED_CODES.has(errorCode)
        || (!usage && selectedAccount.status === 'login_required')),
  );

  const planItems = (usage?.groups ?? [])
    .filter((group) => group.name === '套餐信息')
    .flatMap((group) => group.items);
  const allGroups = (usage?.groups ?? []).filter(
    (group) => group.name !== '其他资源' && group.name !== '套餐信息',
  );

  const rank = (item: UsageItem) => {
    if (item.key !== 'flow') return FLOW_ORDER.length + 1;
    const idx = FLOW_ORDER.indexOf(item.name);
    return idx === -1 ? FLOW_ORDER.length : idx;
  };
  const overviewItems = [...(usage?.overview ?? [])].sort((a, b) => rank(a) - rank(b));
  const smsCount = overviewItems.filter((item) => item.key === 'sms').length;
  const attachedIndices = new Set<number>();

  const cardEntries = overviewItems.map((item) => {
    const detailIdx = allGroups.findIndex(
      (group, idx) =>
        group.key === item.key
        && !attachedIndices.has(idx)
        && (group.name === item.name || (item.key === 'sms' && smsCount === 1)),
    );
    if (detailIdx !== -1) attachedIndices.add(detailIdx);
    return { item, attachedGroup: detailIdx !== -1 ? allGroups[detailIdx] : null };
  });

  const extraGroups = allGroups.filter((_, idx) => !attachedIndices.has(idx));
  const notes = usage?.notes ?? [];

  const syncText = loading
    ? usage
      ? '正在刷新，显示上次查询结果…'
      : '正在查询官方套餐余量…'
    : usage?.queried_at
      ? `北京时间 · 最近查询 ${formatBeijingTime(usage.queried_at)}`
      : errorMessage
        ? '查询未完成'
        : refreshingAccounts
          ? '正在读取共享账号…'
          : '尚未查询套餐余量';

  return (
    <Flex vertical gap={12}>
      <Flex align="center" justify="space-between" wrap gap={8}>
        <Space size={8} wrap>
          <Text strong>{selectedAccount?.phone_masked ?? '尚未选择账号'}</Text>
          {planItems[0] && (
            <Popover
              title="套餐包含信息"
              trigger="click"
              content={<PlanPopoverContent items={planItems} />}
            >
              <Button size="small" icon={<InfoCircleOutlined />}>
                {planItems[0].name}
              </Button>
            </Popover>
          )}
        </Space>
        <Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
          {syncText}
        </Text>
      </Flex>

      {(errorMessage || needsLogin) && (
        <Alert
          type={needsLogin ? 'warning' : 'error'}
          showIcon
          title={errorMessage || '该账号需要恢复登录，可在账号管理中继续。'}
          action={
            needsLogin && selectedAccount ? (
              <Button
                size="small"
                type="primary"
                onClick={() => openAccountManager({ reloginId: selectedAccount.id })}
              >
                恢复登录
              </Button>
            ) : undefined
          }
        />
      )}

      {loading && !usage ? (
        <Row gutter={[12, 12]}>
          {[1, 2, 3].map((idx) => (
            <Col key={idx} xs={24} md={12} xl={8}>
              <Card size="small">
                <Skeleton active paragraph={{ rows: 3 }} />
              </Card>
            </Col>
          ))}
        </Row>
      ) : cardEntries.length === 0 && extraGroups.length === 0 ? (
        <Card size="small">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              !selectedAccount
                ? refreshingAccounts
                  ? '正在读取共享账号…'
                  : '共享账号池为空，请先通过账号管理添加账号。'
                : errorMessage
                  ? '本次余量查询未完成，请点击“刷新信息”重试。'
                  : usage?.message || '官方暂未提供套餐余量。'
            }
          />
        </Card>
      ) : (
        <>
          <Row gutter={[12, 12]}>
            {cardEntries.map(({ item, attachedGroup }, idx) => {
              const exhausted =
                item.remaining_percent !== null
                && item.remaining_percent !== undefined
                && item.remaining !== null
                && item.remaining !== undefined
                && Number(item.remaining) === 0;
              const pct =
                item.remaining_percent !== null && item.remaining_percent !== undefined
                  ? Number(item.remaining_percent)
                  : null;
              const tiny = pct !== null && pct < 1 && Number(item.remaining) > 0;
              const pctText =
                pct === null ? '' : tiny ? '<1%' : `${Math.floor(pct)}%`;

              return (
                <Col key={`${item.name}-${idx}`} xs={24} md={12} xl={8}>
                  <Card
                    size="small"
                    title={item.name}
                    extra={
                      pct !== null ? (
                        <Tag color={exhausted ? 'error' : 'success'} variant="filled">
                          {exhausted ? '已用尽' : '使用中'}
                        </Tag>
                      ) : undefined
                    }
                  >
                    <Flex align="center" justify="space-between" gap={12}>
                      <Flex vertical gap={6} style={{ minWidth: 0 }}>
                        <div>
                          <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                            {item.used_only ? '已用流量' : '可用余量'}
                          </Text>
                          <div style={{ fontSize: 22, lineHeight: 1.25 }}>
                            {renderQuantity(item, item.used_only ? 'used' : 'remaining')}
                          </div>
                        </div>
                        {!item.used_only && (
                          <Space size={12} wrap style={{ fontSize: 12 }}>
                            <span>
                              <Text type="secondary">已用 </Text>
                              {renderQuantity(item, 'used')}
                            </span>
                            <span>
                              <Text type="secondary">总量 </Text>
                              {renderQuantity(item, 'total')}
                            </span>
                          </Space>
                        )}
                      </Flex>

                      {pct !== null && (
                        <Progress
                          type="dashboard"
                          size={76}
                          percent={Math.max(0, Math.min(100, pct))}
                          status={exhausted ? 'exception' : 'normal'}
                          format={() => (
                            <span style={{ fontSize: 12 }} className="tabular-nums">
                              {pctText}
                            </span>
                          )}
                        />
                      )}
                    </Flex>

                    {attachedGroup && (
                      <Collapse
                        ghost
                        size="small"
                        style={{ marginTop: 8 }}
                        items={[
                          {
                            key: 'detail',
                            label: `展开详细信息（${attachedGroup.items.length} 项）`,
                            children: <UsageGroupBody group={attachedGroup} />,
                          },
                        ]}
                      />
                    )}
                  </Card>
                </Col>
              );
            })}
          </Row>

          {extraGroups.length > 0 && (
            <Collapse
              size="small"
              items={extraGroups.map((group, idx) => ({
                key: `${group.name}-${idx}`,
                label: (
                  <Flex align="center" justify="space-between" style={{ width: '100%' }}>
                    <span>{group.name}</span>
                    <Tag variant="filled" className="tabular-nums">
                      {group.items.length} 项
                    </Tag>
                  </Flex>
                ),
                children: <UsageGroupBody group={group} />,
              }))}
            />
          )}
        </>
      )}

      {notes.length > 0 && (
        <Collapse
          size="small"
          items={[
            {
              key: 'notes',
              label: `官方说明（${notes.length}）`,
              children: (
                <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                  {notes.map((note, idx) => (
                    <li key={idx}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {note}
                      </Text>
                    </li>
                  ))}
                </ul>
              ),
            },
          ]}
        />
      )}
    </Flex>
  );
}
