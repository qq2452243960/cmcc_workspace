import { Alert, Button, Flex, Input, Select, Space, Spin, Typography } from 'antd';
import type { CouponPrepareResponse } from '../../api/coupons';
import { buildAccountManagerUrl } from '../../core/events';
import type { CouponFlowView, ReloginResumeStep } from './useCouponUseFlow';

const { Text } = Typography;

export interface CouponPreparePanelProps {
  view: CouponFlowView;
  loginId: string;
  busy: boolean;
  submitted: boolean;
  operation: CouponPrepareResponse | null;
  chargeAmount: string;
  smsCode: string;
  smsSent: boolean;
  reloginResume: ReloginResumeStep | null;
  reloginBusy: boolean;
  onChargeAmountChange: (value: string) => void;
  onSmsCodeChange: (value: string) => void;
  onSendSms: () => void;
  onResumeRelogin: () => void;
}

export function CouponPreparePanel({
  view,
  loginId,
  busy,
  submitted,
  operation,
  chargeAmount,
  smsCode,
  smsSent,
  reloginResume,
  reloginBusy,
  onChargeAmountChange,
  onSmsCodeChange,
  onSendSms,
  onResumeRelogin,
}: CouponPreparePanelProps) {
  return (
    <>
      {busy && !operation && view === 'prepare' && (
        <Flex justify="center" style={{ padding: 20 }}>
          <Spin />
        </Flex>
      )}

      {reloginResume && (
        <Alert
          type="warning"
          showIcon
          title="需要恢复共享账号登录"
          description="请在新标签页完成账号重新登录，完成后返回点击「已恢复，继续」。"
          action={
            <Space size={6} wrap>
              <Button
                size="small"
                type="primary"
                href={buildAccountManagerUrl({ reloginId: loginId })}
                target="_blank"
                rel="noopener noreferrer"
              >
                前往账号管理
              </Button>
              <Button size="small" loading={reloginBusy} onClick={onResumeRelogin}>
                已恢复，继续
              </Button>
            </Space>
          }
        />
      )}

      {view === 'prepare' && operation && !reloginResume && (
        <>
          {operation.kind === 'recharge' && (
            <div>
              <Text strong style={{ display: 'block', marginBottom: 4 }}>
                充值档位方案
              </Text>
              <Select
                style={{ width: '100%' }}
                disabled={busy || submitted}
                value={chargeAmount || undefined}
                placeholder="暂无可用充值方案"
                options={(operation.choices ?? []).map((c) => ({
                  value: c.value,
                  label: c.label,
                }))}
                onChange={onChargeAmountChange}
              />
            </div>
          )}

          {operation.requires_sms && (
            <div>
              <Text strong style={{ display: 'block', marginBottom: 4 }}>
                短信验证码
              </Text>
              <Space.Compact style={{ width: '100%' }}>
                <Input
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="6 位数字验证码"
                  disabled={busy || submitted}
                  value={smsCode}
                  onChange={(event) =>
                    onSmsCodeChange(event.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                />
                <Button disabled={busy || submitted} onClick={onSendSms}>
                  {smsSent ? '重新获取验证码' : '获取验证码'}
                </Button>
              </Space.Compact>
            </div>
          )}
        </>
      )}
    </>
  );
}
