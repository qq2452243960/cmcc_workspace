import { ApiOutlined, CheckCircleOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Flex,
  Input,
  InputNumber,
  Segmented,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { testLingxiApiSource } from '../api/lingxi';
import type {
  LingxiApiMethod,
  LingxiApiPurpose,
  LingxiApiResponseType,
  LingxiApiTestResponse,
  LingxiFeedItem,
} from '../api/lingxi';
import { formatBeijingTime } from '../core/format';
import { useSubmitGuard } from '../shell/hooks/useSubmitGuard';
import { buildApiSourcePayload } from '../pages/lingxi-tasks/taskModel';
import type { ApiSourceFormState } from '../pages/lingxi-tasks/taskModel';

const { Paragraph, Text } = Typography;

export interface ApiSourceFormProps {
  value: ApiSourceFormState;
  onChange: (next: ApiSourceFormState) => void;
  purpose: LingxiApiPurpose;
  disabled?: boolean;
  testButtonText?: string;
  showTimeout?: boolean;
  showItemPicker?: boolean;
  urlAriaLabel?: string;
  onTestResult?: (result: LingxiApiTestResponse) => void;
}

export function ApiSourceForm({
  value,
  onChange,
  purpose,
  disabled = false,
  testButtonText,
  showTimeout = true,
  showItemPicker = true,
  urlAriaLabel = '外部 API 地址',
  onTestResult,
}: ApiSourceFormProps) {
  const { submitting: testing, run } = useSubmitGuard();
  const [testResult, setTestResult] = useState<LingxiApiTestResponse | null>(null);
  const [testError, setTestError] = useState('');
  const [discoveredItems, setDiscoveredItems] = useState<LingxiFeedItem[]>([]);

  const patch = (partial: Partial<ApiSourceFormState>) => {
    setTestError('');
    onChange({ ...value, ...partial });
  };

  const handleTest = async () => {
    await run(async () => {
      setTestError('');
      setTestResult(null);
      try {
        const source = buildApiSourcePayload(value, purpose);
        const result = await testLingxiApiSource(purpose, source);
        setTestResult(result);
        if (result.items) {
          setDiscoveredItems(result.items);
        } else if (purpose !== 'feed' && value.responseType === 'standard') {
          try {
            const feedRes = await testLingxiApiSource('feed', source);
            setDiscoveredItems(feedRes.items ?? []);
          } catch {
            setDiscoveredItems([]);
          }
        }
        onTestResult?.(result);
      } catch (error) {
        setTestError(error instanceof Error ? error.message : 'API 测试获取失败。');
      }
    });
  };

  const pathPlaceholder =
    purpose === 'schedule'
      ? '如 data.run_at 或 items[0].run_at'
      : purpose === 'feed'
        ? '如 data.items（留空取根节点）'
        : '如 data.content 或 items[0].text';

  return (
    <Flex vertical gap={10}>
      <div>
        <Text type="secondary" style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
          仅支持公网 https:// 接口，禁止 3xx 重定向，不携带任何移动账号 Cookie 或 Token
        </Text>
        <Space.Compact style={{ width: '100%' }}>
          <Select<LingxiApiMethod>
            aria-label="API 请求方式"
            disabled={disabled}
            value={value.method}
            onChange={(method) => patch({ method })}
            style={{ width: 92 }}
            options={[
              { value: 'GET', label: 'GET' },
              { value: 'POST', label: 'POST' },
            ]}
          />
          <Input
            aria-label={urlAriaLabel}
            disabled={disabled}
            value={value.url}
            onChange={(event) => patch({ url: event.target.value })}
            placeholder="https://api.example.com/lingxi/feed"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <Button
            htmlType="button"
            icon={<ApiOutlined />}
            disabled={disabled || !value.url.trim()}
            loading={testing}
            onClick={() => void handleTest()}
          >
            {testButtonText ?? (purpose === 'feed' ? '获取候选' : '测试获取')}
          </Button>
        </Space.Compact>
      </div>

      {value.method === 'POST' && (
        <div>
          <Text style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
            POST 请求体（可选，合法 JSON，留空发空对象）
          </Text>
          <Input.TextArea
            aria-label="POST 请求体"
            disabled={disabled}
            rows={2}
            value={value.requestBodyText}
            onChange={(event) => patch({ requestBodyText: event.target.value })}
            placeholder='{"scene": "lingxi"}'
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </div>
      )}

      <Flex align="center" justify="space-between" wrap gap={8}>
        <Segmented<LingxiApiResponseType>
          size="small"
          aria-label="响应解析方式"
          disabled={disabled}
          value={value.responseType}
          onChange={(responseType) => patch({ responseType })}
          options={[
            { value: 'standard', label: '灵犀标准格式' },
            { value: 'json', label: 'JSON 路径提取' },
            { value: 'text', label: '纯文本' },
          ]}
        />
        {showTimeout && (
          <Space size={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              超时
            </Text>
            <InputNumber
              aria-label="API 请求超时秒数"
              size="small"
              disabled={disabled}
              min={1}
              max={15}
              step={1}
              value={value.timeoutSeconds}
              onChange={(val) => patch({ timeoutSeconds: typeof val === 'number' ? val : 5 })}
              className="tabular-nums"
              style={{ width: 68 }}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              秒
            </Text>
          </Space>
        )}
      </Flex>

      {value.responseType === 'json' && (
        <div>
          <Text style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
            JSON 提取路径（支持点分、数组正负下标与引号键名）
          </Text>
          <Input
            aria-label="JSON 提取路径"
            disabled={disabled}
            value={value.extractPath}
            onChange={(event) => patch({ extractPath: event.target.value })}
            placeholder={pathPlaceholder}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </div>
      )}

      {showItemPicker && purpose !== 'feed' && value.responseType === 'standard' && discoveredItems.length > 1 && (
        <div>
          <Text style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
            绑定标准列表条目（可选，默认取首条）
          </Text>
          <Select
            aria-label="绑定标准列表条目"
            allowClear
            disabled={disabled}
            placeholder="默认使用首条活动"
            value={value.itemId || undefined}
            onChange={(itemId) => patch({ itemId: itemId ?? '' })}
            style={{ width: '100%' }}
            options={discoveredItems
              .filter((item) => Boolean(item.id))
              .map((item, idx) => ({
                value: item.id,
                label: `${item.title || `条目 #${idx + 1}`}${item.content ? ` · ${item.content.slice(0, 28)}` : ''}${item.run_at ? ` · ${formatBeijingTime(item.run_at, 'dateTimeSeconds')}` : ''}`,
              }))}
          />
        </div>
      )}

      {testError && <Alert type="error" showIcon title={testError} />}

      {testResult && purpose !== 'feed' && (
        <div
          role="status"
          aria-live="polite"
          style={{
            padding: '8px 10px',
            borderRadius: 6,
            background: 'var(--theme-raised)',
            border: '1px solid var(--ws-line)',
          }}
        >
          <Flex align="center" justify="space-between" wrap gap={6} style={{ marginBottom: 4 }}>
            <Space size={6}>
              <Tag color="success" variant="filled" icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0 }}>
                HTTP {testResult.http_status}
              </Tag>
              <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                {testResult.elapsed_ms} ms
              </Text>
              {testResult.length !== undefined && (
                <Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                  {testResult.length} 字
                </Text>
              )}
            </Space>
            {testResult.title && (
              <Text strong style={{ fontSize: 12 }}>
                {testResult.title}
              </Text>
            )}
          </Flex>
          {testResult.text && (
            <Paragraph
              ellipsis={{ rows: 3, expandable: true, symbol: '展开' }}
              style={{ marginBottom: testResult.description ? 6 : 0, whiteSpace: 'pre-wrap', fontSize: 13 }}
            >
              {testResult.text}
            </Paragraph>
          )}
          {testResult.run_at && (
            <Text strong className="tabular-nums" style={{ display: 'block', fontSize: 13 }}>
              解析时间：{formatBeijingTime(testResult.run_at, 'dateTimeSeconds')}（北京时间）
            </Text>
          )}
          {testResult.description && (
            <Paragraph
              type="secondary"
              ellipsis={{ rows: 3, expandable: true, symbol: '查看说明' }}
              style={{ marginBottom: 0, marginTop: 4, whiteSpace: 'pre-wrap', fontSize: 12 }}
            >
              {testResult.description}
            </Paragraph>
          )}
        </div>
      )}
    </Flex>
  );
}
