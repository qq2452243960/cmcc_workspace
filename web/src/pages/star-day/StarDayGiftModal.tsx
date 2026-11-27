import { Alert, Flex, Input, Modal, Select, Typography } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchStarDayGiftOptions,
  fetchStarDayProducts,
  submitStarDayGift,
} from '../../api/starDay';
import type {
  StarDayAccount,
  StarDayGiftOptions,
  StarDayProduct,
  StarDayStatusResponse,
} from '../../api/starDay';
import { DEFAULT_OFFSETS, OffsetsEditor } from './starDayHelpers';

const { Text } = Typography;

export interface GiftModalTarget {
  products: StarDayProduct[];
  donors: StarDayAccount[];
  initialProductKey: string;
  initialDonorId: string;
}

export async function prepareGiftModalTarget(
  model: StarDayStatusResponse | null,
  product: StarDayProduct | null = null,
  loginId: string | null = null,
): Promise<{ target: GiftModalTarget } | { error: string }> {
  let productsList = model?.products ?? [];
  if (productsList.length === 0) {
    try {
      productsList = (await fetchStarDayProducts()).products;
    } catch (error) {
      return { error: error instanceof Error ? error.message : '读取权益列表失败。' };
    }
  }
  const transferable = productsList.filter((p) => p.transferable);
  const donors = (model?.accounts ?? []).filter(
    (a) =>
      a.status === 'active'
      && a.state !== 'login_required'
      && a.state !== 'auth_failed'
      && a.month_claimed !== true
      && a.eligible !== false,
  );
  if (transferable.length === 0 || donors.length === 0) {
    return {
      error:
        transferable.length === 0
          ? '官方当前没有可赠送权益。'
          : '暂无可赠送账号，已领取账号不能再次使用本月机会。',
    };
  }
  const chosenDonor = donors.find((a) => a.id === loginId) ?? donors[0]!;
  const chosenProduct = product ?? transferable[0]!;
  return {
    target: {
      products: transferable,
      donors,
      initialProductKey: `${chosenProduct.phase}:${chosenProduct.id}`,
      initialDonorId: chosenDonor.id,
    },
  };
}

export interface StarDayGiftModalProps {
  target: GiftModalTarget | null;
  working: boolean;
  runLocked: (action: () => Promise<void>) => Promise<void>;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onRefresh: () => Promise<void>;
}

export function StarDayGiftModal({
  target,
  working,
  runLocked,
  onClose,
  onSuccess,
  onRefresh,
}: StarDayGiftModalProps) {
  const [productKey, setProductKey] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [mode, setMode] = useState<'now' | 'daily'>('now');
  const [recipientKind, setRecipientKind] = useState<'family' | 'phone'>('family');
  const [familyId, setFamilyId] = useState('');
  const [phone, setPhone] = useState('');
  const [offsets, setOffsets] = useState<number[]>(() => [...DEFAULT_OFFSETS]);
  const [options, setOptions] = useState<StarDayGiftOptions | null>(null);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [error, setError] = useState('');

  const optionsSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(
    () => () => {
      mountedRef.current = false;
      optionsSeqRef.current += 1;
    },
    [],
  );

  const loadOptionsForSource = useCallback(async (nextSourceId: string) => {
    const seq = ++optionsSeqRef.current;
    setSourceId(nextSourceId);
    setRecipientKind('family');
    setFamilyId('');
    setOptions(null);
    setOptionsLoading(true);
    setError('');
    try {
      const nextOptions = await fetchStarDayGiftOptions(nextSourceId);
      if (seq !== optionsSeqRef.current || !mountedRef.current) return;
      setOptions(nextOptions);
      setOptionsLoading(false);
    } catch (err) {
      if (seq !== optionsSeqRef.current || !mountedRef.current) return;
      setOptionsLoading(false);
      setError(err instanceof Error ? err.message : '读取亲友列表失败。');
    }
  }, []);

  useEffect(() => {
    if (!target) {
      optionsSeqRef.current += 1;
      return;
    }
    setProductKey(target.initialProductKey);
    setMode('now');
    setPhone('');
    setOffsets([...DEFAULT_OFFSETS]);
    void loadOptionsForSource(target.initialDonorId);
    return () => {
      optionsSeqRef.current += 1;
    };
  }, [target, loadOptionsForSource]);

  const handleSubmit = async () => {
    if (!target || !options || working) return;
    const chosen = target.products.find((p) => `${p.phase}:${p.id}` === productKey);
    if (!chosen) return;
    await runLocked(async () => {
      try {
        const recipient =
          recipientKind === 'phone'
            ? { kind: 'phone' as const, phone: phone.trim() }
            : { kind: 'family' as const, id: familyId };
        const res = await submitStarDayGift({
          product_id: chosen.id,
          phase: chosen.phase,
          login_ids: [sourceId],
          recipient,
          mode,
          ...(mode === 'daily' ? { offsets_ms: offsets } : {}),
        });
        onClose();
        onSuccess(res.message);
        await onRefresh();
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : '赠送失败。');
        }
      }
    });
  };

  return (
    <Modal
      open={target !== null}
      title="赠送星动日权益"
      okText={mode === 'daily' ? '确认并启用抢购赠送' : '确认赠送'}
      cancelText="取消"
      confirmLoading={working}
      okButtonProps={{
        disabled:
          working
          || !target
          || !options
          || optionsLoading
          || (recipientKind === 'family'
            ? !familyId
            : !/^1[3-9]\d{9}$/.test(phone.trim())),
      }}
      onOk={() => void handleSubmit()}
      onCancel={() => {
        if (!working) onClose();
      }}
    >
      {target && (
        <Flex vertical gap={12}>
          <div>
            <Text style={{ display: 'block', marginBottom: 4 }}>来源账号</Text>
            <Select
              style={{ width: '100%' }}
              disabled={working || optionsLoading}
              value={sourceId}
              options={target.donors.map((a) => ({
                value: a.id,
                label: `${a.name || a.phone_masked} · ${a.phone_masked}`,
              }))}
              onChange={(id) => void loadOptionsForSource(id)}
            />
          </div>

          <div>
            <Text style={{ display: 'block', marginBottom: 4 }}>赠送权益</Text>
            <Select
              style={{ width: '100%' }}
              value={productKey}
              options={target.products.map((p) => ({
                value: `${p.phase}:${p.id}`,
                label: `${p.name} · 第 ${p.phase} 组`,
              }))}
              onChange={setProductKey}
            />
          </div>

          <div>
            <Text style={{ display: 'block', marginBottom: 4 }}>赠送方式</Text>
            <Select
              style={{ width: '100%' }}
              value={mode}
              options={[
                { value: 'now', label: '立即赠送' },
                { value: 'daily', label: '每日 10:00 抢购赠送' },
              ]}
              onChange={setMode}
            />
          </div>

          <div>
            <Text style={{ display: 'block', marginBottom: 4 }}>接收人类型</Text>
            <Select
              style={{ width: '100%' }}
              value={recipientKind}
              options={[
                { value: 'family', label: '亲友号码' },
                ...(options?.can_send_other
                  ? [{ value: 'phone', label: '其他中国移动号码（卓越卡）' }]
                  : []),
              ]}
              onChange={(value) => setRecipientKind(value as 'family' | 'phone')}
            />
          </div>

          {recipientKind === 'family' ? (
            <div>
              <Text style={{ display: 'block', marginBottom: 4 }}>接收亲友</Text>
              <Select
                style={{ width: '100%' }}
                loading={optionsLoading}
                placeholder="请选择接收亲友"
                value={familyId || undefined}
                options={(options?.family ?? []).map((m) => ({
                  value: m.id,
                  label: `${m.name} · ${m.phone_masked}`,
                }))}
                onChange={setFamilyId}
              />
            </div>
          ) : (
            <div>
              <Text style={{ display: 'block', marginBottom: 4 }}>中国移动手机号</Text>
              <Input
                maxLength={11}
                placeholder="输入 11 位中国移动手机号"
                value={phone}
                onChange={(event) =>
                  setPhone(event.target.value.replace(/\D/g, '').slice(0, 11))
                }
              />
            </div>
          )}

          {mode === 'daily' && (
            <OffsetsEditor values={offsets} disabled={working} onChange={setOffsets} />
          )}

          {error && <Alert type="error" showIcon title={error} />}
        </Flex>
      )}
    </Modal>
  );
}
