import {
  GiftOutlined,
  HistoryOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { Button, Card, Empty, Flex, Space, Table, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { fetchStarDayProducts, stopStarDayJob } from '../../api/starDay';
import type { StarDayHistoryEntry, StarDayJob, StarDayProduct } from '../../api/starDay';
import { formatBeijingTime } from '../../core/format';
import { renderStarTag } from './starDayHelpers';
import type { StarDayFeedback } from './useStarDayData';

const { Text } = Typography;

export interface StarDayBenefitsTabProps {
  products: StarDayProduct[];
  jobs: StarDayJob[];
  working: boolean;
  mutate: (action: () => Promise<void>, refreshAfter?: boolean) => Promise<void>;
  onProductsLoaded: (products: StarDayProduct[]) => void;
  onFeedback: (feedback: StarDayFeedback) => void;
  onOpenImmediateClaim: (product: StarDayProduct) => void;
  onOpenReservation: (product: StarDayProduct) => void;
  onOpenGift: (product: StarDayProduct) => void;
  onOpenRecords: (title: string, items: StarDayHistoryEntry[]) => void;
}

export function StarDayBenefitsTab({
  products,
  jobs,
  working,
  mutate,
  onProductsLoaded,
  onFeedback,
  onOpenImmediateClaim,
  onOpenReservation,
  onOpenGift,
  onOpenRecords,
}: StarDayBenefitsTabProps) {
  const productColumns: TableColumnsType<StarDayProduct> = [
    { title: '权益名称', dataIndex: 'name', key: 'name', render: (v: string) => <Text strong>{v}</Text> },
    { title: '组别', dataIndex: 'phase', key: 'phase', width: 90, render: (v) => `第 ${v} 组` },
    {
      title: '库存',
      dataIndex: 'stock',
      key: 'stock',
      width: 115,
      render: (stock?: number | null) =>
        stock == null ? '以官方为准' : stock >= 100 ? '已领完' : `已领 ${stock}%`,
    },
    {
      title: '等级要求',
      dataIndex: 'level_description',
      key: 'level',
      render: (v?: string) => v || '按账号全球通等级校验',
    },
    {
      title: '操作',
      key: 'actions',
      width: 220,
      render: (_, p) => (
        <Space size={6} wrap>
          <Button
            size="small"
            type="primary"
            disabled={working}
            onClick={() => onOpenImmediateClaim(p)}
          >
            立即领取
          </Button>
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            disabled={working}
            onClick={() => onOpenReservation(p)}
          >
            预约抢购
          </Button>
          {p.transferable ? (
            <Button
              size="small"
              icon={<GiftOutlined />}
              disabled={working}
              onClick={() => onOpenGift(p)}
            >
              赠送
            </Button>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              不可赠送
            </Text>
          )}
        </Space>
      ),
    },
  ];

  const jobColumns: TableColumnsType<StarDayJob> = [
    {
      title: '目标权益',
      key: 'name',
      render: (_, j) => (
        <Text strong>
          {j.product_name} · {j.login_ids?.length ?? 0} 个账号
          {j.is_gift ? ` · 赠予 ${j.recipient_label || ''}` : ''}
        </Text>
      ),
    },
    {
      title: '计划时间',
      key: 'time',
      width: 210,
      render: (_, j) => (
        <Text className="tabular-nums ws-nowrap" style={{ fontSize: 12 }}>
          {j.immediate ? '立即 · ' : '下次 · '}
          {formatBeijingTime(j.at, 'locale')}
          {j.immediate ? '' : ' · 每日 10:00'}
        </Text>
      ),
    },
    {
      title: '模式与偏移',
      key: 'mode',
      render: (_, j) => (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {j.immediate
            ? j.is_gift
              ? '赠送权益 · 单账号一次'
              : '手动领取 · 每账号一次'
            : `${j.burst_count ?? j.offsets_ms?.length ?? 0} 轮 · ${(j.offsets_ms ?? []).join('、')} ms`}
        </Text>
      ),
    },
    { title: '状态', dataIndex: 'state', key: 'state', width: 100, render: (s: string) => renderStarTag(s) },
    {
      title: '操作',
      key: 'actions',
      width: 150,
      render: (_, j) => (
        <Space size={6}>
          <Button
            size="small"
            icon={<HistoryOutlined />}
            onClick={() =>
              onOpenRecords(`${j.product_name} · 抢购记录`, Object.values(j.results ?? {}))
            }
          >
            记录
          </Button>
          <Button
            size="small"
            danger
            disabled={working}
            onClick={() =>
              void mutate(async () => {
                await stopStarDayJob(j.id);
                onFeedback({ type: 'success', text: '任务已停止并从列表移除。' });
              })
            }
          >
            {j.enabled ? '停止' : '删除'}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <Flex vertical gap={16}>
      <Card
        size="small"
        title="当期权益列表"
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            disabled={working}
            onClick={() =>
              void mutate(async () => {
                const res = await fetchStarDayProducts();
                onProductsLoaded(res.products);
                onFeedback({ type: 'success', text: '官方权益列表已更新。' });
              }, false)
            }
          >
            刷新权益
          </Button>
        }
      >
        <Table
          rowKey={(row) => `${row.phase}:${row.id}`}
          size="small"
          tableLayout="fixed"
          columns={productColumns}
          dataSource={products}
          pagination={false}
          scroll={{ x: 720 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="点击“刷新权益”读取官方当期权益列表"
              />
            ),
          }}
        />
      </Card>

      <Card size="small" title="抢购预约与领取任务">
        <Table
          rowKey="id"
          size="small"
          tableLayout="fixed"
          columns={jobColumns}
          dataSource={[...jobs].reverse()}
          pagination={false}
          scroll={{ x: 760 }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无领取任务，可从上方选择权益立即领取或预约抢购。"
              />
            ),
          }}
        />
      </Card>
    </Flex>
  );
}
