import { CopyOutlined } from '@ant-design/icons';
import { Button, Flex, Input, Typography } from 'antd';
import { useState } from 'react';
import { copyToClipboard } from '../../core/http';

export function CouponCopyButton({ value, label, compact = false }: {
  value: string;
  label: string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <Flex vertical gap={4} align="start" style={{ maxWidth: '100%' }}>
      <Button
        type={compact ? 'text' : 'default'}
        size={compact ? 'small' : 'middle'}
        aria-label={`复制${label}`}
        icon={<CopyOutlined />}
        onClick={async () => setCopied(await copyToClipboard(value))}
      >
        {compact ? null : `复制${label}`}
      </Button>
      {copied !== null && (
        <Typography.Text role="status" type={copied ? 'success' : 'secondary'}>
          {copied ? `已复制${label}` : `请手动复制${label}`}
        </Typography.Text>
      )}
      {copied === false && (
        <Input.TextArea
          aria-label={`手动复制${label}`}
          readOnly
          value={value}
          autoFocus
          rows={compact ? 1 : 3}
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </Flex>
  );
}
