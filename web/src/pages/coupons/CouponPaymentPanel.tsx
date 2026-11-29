import { ExportOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Space, Typography } from 'antd';
import { CouponCopyButton } from './CouponCopyButton';
import type { CouponFlowView, CouponPaymentData, ReloginResumeStep } from './useCouponUseFlow';

const { Text } = Typography;

export interface CouponPaymentPanelProps {
  view: CouponFlowView;
  busy: boolean;
  reloginResume: ReloginResumeStep | null;
  orderPayable: boolean;
  paymentData: CouponPaymentData | null;
  captchaRequired: boolean;
  confirmCancelOpen: boolean;
  onRefreshPaymentLink: () => void;
  onDismissCancel: () => void;
  onConfirmCancelOrder: () => void;
}

export function CouponPaymentPanel({
  view,
  busy,
  reloginResume,
  orderPayable,
  paymentData,
  captchaRequired,
  confirmCancelOpen,
  onRefreshPaymentLink,
  onDismissCancel,
  onConfirmCancelOrder,
}: CouponPaymentPanelProps) {
  return (
    <>
      {view === 'payment' && paymentData && !reloginResume && (
        <Flex vertical gap={10} align="center">
          <Space size={16}>
            {paymentData.amount && (
              <Text>
                实付：<Text strong className="tabular-nums">¥{paymentData.amount}</Text>
              </Text>
            )}
            {paymentData.creditAmount != null && (
              <Text>
                到账：<Text strong className="tabular-nums">¥{paymentData.creditAmount}</Text>
              </Text>
            )}
          </Space>

          {paymentData.qrImage && (
            <div style={{ padding: 12, background: '#ffffff', borderRadius: 8 }}>
              <img
                src={paymentData.qrImage}
                alt="支付宝付款二维码"
                style={{ width: 196, height: 196, display: 'block' }}
              />
            </div>
          )}
          <Text type="secondary" style={{ fontSize: 12 }}>
            请使用手机支付宝扫码付款，或在下方打开官方支付宝页面完成支付。
          </Text>

          <Space wrap>
            {paymentData.paymentUrl && (
              <>
                <Button
                  type="primary"
                  icon={<ExportOutlined />}
                  href={paymentData.paymentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  打开支付宝付款
                </Button>
                <CouponCopyButton key={paymentData.paymentUrl} value={paymentData.paymentUrl} label="支付链接" />
              </>
            )}
            {orderPayable && (
              <Button disabled={busy} onClick={onRefreshPaymentLink}>
                刷新支付链接
              </Button>
            )}
          </Space>
        </Flex>
      )}

      {view === 'payment' && orderPayable && !busy && !paymentData && !reloginResume && !captchaRequired && (
        <Button onClick={onRefreshPaymentLink}>重新获取支付链接</Button>
      )}

      {confirmCancelOpen && (
        <Alert
          type="error"
          showIcon
          title="确认取消这笔未支付订单？"
          description="取消后将向官方申请释放原卡券占用。"
          action={
            <Space>
              <Button size="small" disabled={busy} onClick={onDismissCancel}>
                保留
              </Button>
              <Button
                size="small"
                danger
                type="primary"
                loading={busy}
                onClick={onConfirmCancelOrder}
              >
                确认取消
              </Button>
            </Space>
          }
        />
      )}
    </>
  );
}
