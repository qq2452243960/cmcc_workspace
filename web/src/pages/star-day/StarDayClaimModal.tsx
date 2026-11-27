import { Alert, Checkbox, Flex, Modal, Select, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { createStarDayJob, fetchStarDayProducts, submitStarDayClaim } from '../../api/starDay';
import type { StarDayAccount, StarDayProduct } from '../../api/starDay';
import { DEFAULT_OFFSETS, OffsetsEditor } from './starDayHelpers';

const { Text } = Typography;

export interface ClaimModalRequest {
  claimNow: boolean;
  product: StarDayProduct | null;
  loginId: string | null;
  snapshotAccounts: StarDayAccount[];
  snapshotProducts: StarDayProduct[];
}

export interface StarDayClaimModalProps {
  request: ClaimModalRequest | null;
  accounts: StarDayAccount[];
  working: boolean;
  runLocked: (action: () => Promise<void>) => Promise<void>;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onRefresh: () => Promise<void>;
}

export function StarDayClaimModal({
  request,
  accounts,
  working,
  runLocked,
  onClose,
  onSuccess,
  onRefresh,
}: StarDayClaimModalProps) {
  const [products, setProducts] = useState<StarDayProduct[]>([]);
  const [selectedProductKey, setSelectedProductKey] = useState('');
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [offsets, setOffsets] = useState<number[]>(() => [...DEFAULT_OFFSETS]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [error, setError] = useState('');
  const catalogAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(
    () => () => {
      mountedRef.current = false;
      catalogAbortRef.current?.abort();
      catalogAbortRef.current = null;
    },
    [],
  );

  useEffect(() => {
    catalogAbortRef.current?.abort();
    catalogAbortRef.current = null;
    if (!request) return;

    const eligibleIds = request.claimNow
      ? request.snapshotAccounts
          .filter(
            (a) =>
              a.status === 'active'
              && a.state !== 'login_required'
              && a.month_claimed !== true
              && (!request.loginId || a.id === request.loginId),
          )
          .map((a) => a.id)
      : request.snapshotAccounts
          .filter((a) => a.status === 'active' && a.state !== 'login_required')
          .map((a) => a.id);

    const initialList = request.claimNow && request.loginId ? [] : request.snapshotProducts;
    const initialKey = request.product
      ? `${request.product.phase}:${request.product.id}`
      : initialList[0]
        ? `${initialList[0].phase}:${initialList[0].id}`
        : '';

    setProducts(initialList);
    setSelectedProductKey(initialKey);
    setSelectedAccountIds(eligibleIds);
    setOffsets([...DEFAULT_OFFSETS]);
    setCatalogLoading(request.claimNow && initialList.length === 0);
    setError('');

    if (request.claimNow && initialList.length === 0) {
      const controller = new AbortController();
      catalogAbortRef.current = controller;
      void (async () => {
        try {
          const res = await fetchStarDayProducts(request.loginId ?? undefined, controller.signal);
          if (controller.signal.aborted) return;
          const list = res.products;
          setProducts(list);
          setSelectedProductKey(
            request.product
              ? `${request.product.phase}:${request.product.id}`
              : list[0]
                ? `${list[0].phase}:${list[0].id}`
                : '',
          );
          setCatalogLoading(false);
          setError(list.length === 0 ? '官方当前暂无可选权益。' : '');
        } catch (err) {
          if (controller.signal.aborted) return;
          setCatalogLoading(false);
          setError(err instanceof Error ? err.message : '读取官方权益失败。');
        } finally {
          if (catalogAbortRef.current === controller) {
            catalogAbortRef.current = null;
          }
        }
      })();
    }

    return () => {
      catalogAbortRef.current?.abort();
      catalogAbortRef.current = null;
    };
  }, [request]);

  const handleSubmit = async () => {
    if (!request || working) return;
    const targetProduct = request.claimNow
      ? products.find((p) => `${p.phase}:${p.id}` === selectedProductKey)
      : request.product;
    if (!targetProduct) {
      setError('请选择要领取的权益。');
      return;
    }
    if (selectedAccountIds.length === 0) {
      setError('请至少选择一个账号。');
      return;
    }
    await runLocked(async () => {
      try {
        const res = request.claimNow
          ? await submitStarDayClaim({
              product_id: targetProduct.id,
              phase: targetProduct.phase,
              login_ids: selectedAccountIds,
            })
          : await createStarDayJob({
              product_id: targetProduct.id,
              phase: targetProduct.phase,
              login_ids: selectedAccountIds,
              offsets_ms: offsets,
            });
        onClose();
        onSuccess(res.message);
        await onRefresh();
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : '提交失败。');
        }
      }
    });
  };

  return (
    <Modal
      open={request !== null}
      title={request?.claimNow ? '立即领取权益' : '配置每月权益抢购预约'}
      okText={request?.claimNow ? '确认立即领取' : '启用自动领取'}
      cancelText="取消"
      confirmLoading={working}
      okButtonProps={{
        disabled:
          working
          || !request
          || selectedAccountIds.length === 0
          || (request.claimNow && !selectedProductKey),
      }}
      onOk={() => void handleSubmit()}
      onCancel={() => {
        catalogAbortRef.current?.abort();
        catalogAbortRef.current = null;
        if (!working) onClose();
      }}
    >
      {request && (
        <Flex vertical gap={12}>
          <Text type="secondary">
            {request.claimNow
              ? '先核对官方本月领取记录；已领取的账号不重复提交，未领取的账号各尝试一次。'
              : '每天北京时间 10:00 对未成功账号开抢，直到当月成功；下个月自动继续。'}
          </Text>

          {request.claimNow ? (
            <div>
              <Text style={{ display: 'block', marginBottom: 4 }}>选择权益</Text>
              <Select
                style={{ width: '100%' }}
                loading={catalogLoading}
                value={selectedProductKey || undefined}
                placeholder={catalogLoading ? '正在读取官方权益…' : '请选择权益'}
                options={products.map((p) => ({
                  value: `${p.phase}:${p.id}`,
                  label: `${p.name} · 第 ${p.phase} 组 · ${
                    p.stock == null ? '库存以官方为准' : p.stock >= 100 ? '已领完' : `已领 ${p.stock}%`
                  }`,
                }))}
                onChange={setSelectedProductKey}
              />
            </div>
          ) : (
            <Text strong>目标权益：{request.product?.name}</Text>
          )}

          <div>
            <Text strong style={{ display: 'block', marginBottom: 6 }}>
              参与账号（已选 {selectedAccountIds.length} 个）
            </Text>
            <Checkbox.Group
              value={selectedAccountIds}
              onChange={(vals) => setSelectedAccountIds(vals.map(String))}
            >
              <Flex vertical gap={4}>
                {accounts.map((a) => {
                  const disabled =
                    a.status !== 'active'
                    || a.state === 'login_required'
                    || (request.claimNow && a.month_claimed === true);
                  return (
                    <Checkbox key={a.id} value={a.id} disabled={disabled}>
                      {a.name || a.phone_masked} · {a.phone_masked}
                      {disabled
                        ? a.month_claimed
                          ? '（本月已领取）'
                          : '（需要重新登录）'
                        : ''}
                    </Checkbox>
                  );
                })}
              </Flex>
            </Checkbox.Group>
          </div>

          {!request.claimNow && (
            <OffsetsEditor values={offsets} disabled={working} onChange={setOffsets} />
          )}

          {error && <Alert type="error" showIcon title={error} />}
        </Flex>
      )}
    </Modal>
  );
}
