import { Alert, Card, Drawer, Empty, Flex, Table, Tag, Typography } from 'antd';
import type { RechargeAccountSnapshot, RechargeJobSnapshot } from '../../api/recharge';
import { formatBeijingTime } from '../../core/format';
import { PRIZE_LABELS, prizeTitle } from './rechargeModel';
import type { PrizesDrawerState } from './rechargeModel';

const { Text } = Typography;

export interface RechargeDrawersProps {
  prizesDrawer: PrizesDrawerState | null;
  onClosePrizes: () => void;
  detailJobId: string | null;
  detailAccount: RechargeAccountSnapshot | null;
  detailJob: RechargeJobSnapshot | null;
  onCloseDetail: () => void;
}

export function RechargeDrawers({
  prizesDrawer,
  onClosePrizes,
  detailJobId,
  detailAccount,
  detailJob,
  onCloseDetail,
}: RechargeDrawersProps) {
  return (
    <>
      <Drawer
        open={prizesDrawer !== null}
        title={
          prizesDrawer
            ? `${prizesDrawer.login.name || prizesDrawer.login.phone_masked} · 官方奖品记录`
            : '官方奖品记录'
        }
        size={520}
        onClose={onClosePrizes}
        destroyOnHidden
      >
        {prizesDrawer?.error && (
          <Alert type="error" showIcon title={prizesDrawer.error} style={{ marginBottom: 12 }} />
        )}
        <Table
          rowKey="_rowKey"
          size="small"
          loading={prizesDrawer?.loading}
          pagination={false}
          dataSource={(prizesDrawer?.items ?? []).map((item, idx) => ({
            ...item,
            _rowKey: `${item.prizeName ?? item.name ?? ''}-${item.getTime ?? ''}-${idx}`,
          }))}
          columns={[
            {
              title: '奖品',
              key: 'name',
              render: (_, p) => (
                <Flex vertical gap={2}>
                  <Text strong>{prizeTitle(p)}</Text>
                  {p.subTitle && (
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {p.subTitle}
                    </Text>
                  )}
                </Flex>
              ),
            },
            {
              title: '时间',
              dataIndex: 'getTime',
              key: 'time',
              width: 150,
              render: (v) => v || '—',
            },
            {
              title: '状态',
              dataIndex: 'sendStatus',
              key: 'status',
              width: 90,
              render: (st) => (
                <Tag color={st === 'EXPIRED' ? 'default' : 'success'} variant="filled">
                  {PRIZE_LABELS[String(st ?? '')] || '已记录'}
                </Tag>
              ),
            },
          ]}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无奖品记录。" />,
          }}
        />
      </Drawer>

      <Drawer
        open={detailJobId !== null}
        title={`${detailAccount?.name || '账号'} · 领取记录`}
        size={520}
        onClose={onCloseDetail}
        destroyOnHidden
      >
        {detailJob ? (
          <Flex vertical gap={12}>
            <Alert
              type="info"
              showIcon
              title={`每周三 07:55 准备、08:00 领取 · 提交 ${detailJob.submissions ?? 0} / ${detailJob.max_attempts} 次 · 检查 ${detailJob.attempts ?? 0} 轮`}
            />
            {(detailJob.history ?? []).length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={detailJob.message || '尚未开始执行。'}
              />
            ) : (
              [...(detailJob.history ?? [])].reverse().map((item, idx) => (
                <Card
                  key={idx}
                  size="small"
                  title={formatBeijingTime(item.time, 'dateTimeSeconds')}
                >
                  <Text>{item.message}</Text>
                </Card>
              ))
            )}
          </Flex>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无任务记录。" />
        )}
      </Drawer>
    </>
  );
}
