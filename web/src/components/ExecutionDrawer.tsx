import { ApiOutlined } from '@ant-design/icons';
import { Alert, Card, Collapse, Descriptions, Drawer, Empty, Flex, Space, Spin, Tag, Typography } from 'antd';
import type { LingxiAttempt, LingxiContentResolution, LingxiTask } from '../api/lingxi';
import { formatBeijingTime } from '../core/format';
import { TaskStateTag } from './StatusBadge';

const { Paragraph, Text } = Typography;

export interface ExecutionDrawerProps {
  open: boolean;
  loading: boolean;
  task: LingxiTask | null;
  error?: string;
  onClose: () => void;
}

function ResolutionBlock({ resolution, label = '本轮实际发送内容' }: { resolution: LingxiContentResolution; label?: string }) {
  const sourceTag =
    resolution.source === 'api'
      ? { color: 'success', text: 'API 实时获取' }
      : resolution.source === 'fallback'
        ? { color: 'warning', text: '兜底降级发送' }
        : resolution.source === 'failed'
          ? { color: 'error', text: 'API 获取失败' }
          : { color: 'default', text: '手动内容' };

  return (
    <Flex vertical gap={6}>
      <Flex align="center" justify="space-between" wrap gap={6}>
        <Space size={6} wrap>
          <Text strong style={{ fontSize: 12 }}>
            {label}
          </Text>
          <Tag color={sourceTag.color} variant="filled" style={{ marginInlineEnd: 0, fontSize: 11 }}>
            {sourceTag.text}
          </Tag>
          {resolution.cache_hit && (
            <Tag color="cyan" variant="filled" style={{ marginInlineEnd: 0, fontSize: 11 }}>
              合并复用
            </Tag>
          )}
        </Space>
        <Text type="secondary" className="tabular-nums" style={{ fontSize: 11 }}>
          {resolution.fetched_at ? formatBeijingTime(resolution.fetched_at, 'dateTimeSeconds') : ''}
          {resolution.elapsed_ms > 0 ? ` · ${resolution.elapsed_ms}ms` : ''}
        </Text>
      </Flex>
      {resolution.error && (
        <Alert
          type={resolution.fallback_used ? 'warning' : 'error'}
          showIcon
          title={resolution.error}
        />
      )}
      {resolution.text && (
        <Paragraph
          copyable={{ text: resolution.text }}
          style={{
            marginBottom: 0,
            padding: 10,
            borderRadius: 6,
            background: 'var(--theme-raised)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {resolution.text}
        </Paragraph>
      )}
    </Flex>
  );
}

function AttemptCard({ attempt }: { attempt: LingxiAttempt }) {
  const emptyText =
    attempt.status === 'planned'
      ? '等待发送。'
      : attempt.status === 'queued'
        ? '已入队，等待空闲名额…'
        : attempt.status === 'receiving'
          ? '正在接收回复…'
          : '暂无回复内容。';

  return (
    <Card
      size="small"
      title={
        <Flex align="center" justify="space-between" gap={8}>
          <Text strong className="tabular-nums">
            第 {attempt.index} 次
          </Text>
          <TaskStateTag state={attempt.status} />
        </Flex>
      }
    >
      <Flex vertical gap={8}>
        <Descriptions
          size="small"
          column={1}
          items={[
            {
              key: 'planned',
              label: '计划时间',
              children: (
                <Text className="tabular-nums">
                  {formatBeijingTime(attempt.planned_at, 'dateTimeMillis', { invalidFallback: '—' })}
                </Text>
              ),
            },
            {
              key: 'sent',
              label: '实际发起',
              children: (
                <Text className="tabular-nums">
                  {formatBeijingTime(attempt.sent_at, 'dateTimeMillis', { invalidFallback: '—' })}
                </Text>
              ),
            },
            ...(attempt.queued_at
              ? [
                  {
                    key: 'queued',
                    label: '排队信息',
                    children: (
                      <Text className="tabular-nums">
                        入队 {formatBeijingTime(attempt.queued_at, 'dateTimeMillis', { invalidFallback: '—' })} · 等待{' '}
                        {attempt.queue_wait_seconds === undefined
                          ? '中'
                          : `${attempt.queue_wait_seconds} 秒`}
                      </Text>
                    ),
                  },
                ]
              : []),
          ]}
        />

        {attempt.text ? (
          <Paragraph
            copyable={{ text: attempt.text }}
            style={{
              marginBottom: 0,
              padding: 10,
              borderRadius: 6,
              background: 'var(--theme-raised)',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {attempt.text}
          </Paragraph>
        ) : !attempt.cards?.length ? (
          <Text type="secondary">{emptyText}</Text>
        ) : null}

        {attempt.cards && attempt.cards.length > 0 && (
          <Collapse
            size="small"
            items={attempt.cards.map((content, idx) => ({
              key: String(idx),
              label: `结构化卡片内容 #${idx + 1}`,
              children: (
                <pre
                  style={{
                    margin: 0,
                    overflow: 'auto',
                    fontSize: 12,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {content}
                </pre>
              ),
            }))}
          />
        )}

        {attempt.error && <Alert type="error" showIcon title={attempt.error} />}
        {attempt.truncated && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            回复较长，本地保存内容已截断。
          </Text>
        )}
      </Flex>
    </Card>
  );
}

export function ExecutionDrawer({ open, loading, task, error, onClose }: ExecutionDrawerProps) {
  return (
    <Drawer
      title="执行记录与回复详情"
      open={open}
      onClose={onClose}
      size={620}
      destroyOnHidden
      focusable={{ trap: true, focusTriggerAfterClose: true }}
    >
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} />}

      {loading && !task ? (
        <Flex justify="center" style={{ padding: 48 }}>
          <Spin description="正在读取执行记录…" />
        </Flex>
      ) : !task ? (
        <Empty description="暂无任务详情" />
      ) : (
        <Flex vertical gap={14}>
          <Card size="small">
            <Flex vertical gap={8}>
              <Flex align="center" justify="space-between" wrap gap={8}>
                <Flex align="center" gap={8}>
                  <Text strong>{task.account_name}</Text>
                  {task.phone_masked && task.phone_masked !== task.account_name && (
                    <Text type="secondary" className="tabular-nums">
                      {task.phone_masked}
                    </Text>
                  )}
                </Flex>
                <Flex align="center" gap={6} wrap>
                  <Tag variant="filled" className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                    {task.repeat_count} 次 · 间隔 {task.interval} 秒
                  </Tag>
                  <Tag color={task.weekly ? 'blue' : 'default'} variant="filled" style={{ marginInlineEnd: 0 }}>
                    {task.weekly ? '每周重复' : '仅一次'}
                  </Tag>
                  <TaskStateTag state={task.state} />
                </Flex>
              </Flex>
              {task.title && <Text strong>{task.title}</Text>}
              {task.message && <Text type="secondary">{task.message}</Text>}

              {(task.content_mode === 'api' || task.time_mode === 'api') && (
                <Descriptions
                  size="small"
                  column={1}
                  items={[
                    ...(task.content_mode === 'api' && task.content_source_summary
                      ? [
                          {
                            key: 'content_api',
                            label: '内容 API',
                            children: (
                              <Space size={6} wrap>
                                <Tag color="blue" variant="filled" icon={<ApiOutlined />} style={{ marginInlineEnd: 0 }}>
                                  {task.content_source_summary.method}
                                </Tag>
                                <Text style={{ wordBreak: 'break-all', fontSize: 12 }}>
                                  {task.content_source_summary.url_display}
                                </Text>
                                {task.content_source_summary.fetch_before_seconds && (
                                  <Text type="secondary" style={{ fontSize: 12 }}>
                                    提前 {task.content_source_summary.fetch_before_seconds}s
                                  </Text>
                                )}
                              </Space>
                            ),
                          },
                        ]
                      : []),
                    ...(task.time_mode === 'api' && task.schedule_source_summary
                      ? [
                          {
                            key: 'schedule_api',
                            label: '时间 API',
                            children: (
                              <Text style={{ wordBreak: 'break-all', fontSize: 12 }}>
                                {task.schedule_source_summary.method} {task.schedule_source_summary.url_display}
                                {task.schedule_resolution?.synced_at
                                  ? `（最近同步 ${formatBeijingTime(task.schedule_resolution.synced_at, 'dateTimeSeconds')}）`
                                  : ''}
                              </Text>
                            ),
                          },
                        ]
                      : []),
                  ]}
                />
              )}

              {task.content_resolution ? (
                <ResolutionBlock resolution={task.content_resolution} />
              ) : task.content ? (
                <Paragraph
                  copyable={{ text: task.content }}
                  style={{
                    marginBottom: 0,
                    padding: 10,
                    borderRadius: 6,
                    background: 'var(--theme-raised)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {task.content}
                </Paragraph>
              ) : (
                <Text type="secondary">执行前将从配置的 HTTPS API 实时获取发送内容。</Text>
              )}

              {task.description && (
                <Collapse
                  size="small"
                  items={[
                    {
                      key: 'activity-desc',
                      label: '活动说明描述',
                      children: (
                        <Paragraph
                          copyable={{ text: task.description }}
                          style={{
                            marginBottom: 0,
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                            fontSize: 12,
                          }}
                        >
                          {task.description}
                        </Paragraph>
                      ),
                    },
                  ]}
                />
              )}
            </Flex>
          </Card>

          <Flex vertical gap={10}>
            <Text strong>本轮执行明细（{task.attempts.length}）</Text>
            {task.attempts.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="任务尚未执行，回复会分别保存在这里。"
              />
            ) : (
              task.attempts.map((attempt) => (
                <AttemptCard key={`${attempt.index}-${attempt.planned_at ?? ''}`} attempt={attempt} />
              ))
            )}
          </Flex>

          {task.history && task.history.length > 0 && (
            <Collapse
              items={[
                {
                  key: 'history',
                  label: `往期记录（${task.history.length} 轮）`,
                  children: (
                    <Flex vertical gap={12}>
                      {[...task.history].reverse().map((run, runIndex) => (
                        <Flex vertical gap={8} key={`${run.run_at}-${runIndex}`}>
                          <Text type="secondary" className="tabular-nums">
                            执行轮次：{formatBeijingTime(run.run_at, 'dateTimeSeconds', { invalidFallback: '—' })}
                          </Text>
                          {run.content_resolution && (
                            <ResolutionBlock resolution={run.content_resolution} label="该轮实际发送内容" />
                          )}
                          {run.attempts.map((attempt) => (
                            <AttemptCard
                              key={`${run.run_at}-${attempt.index}`}
                              attempt={attempt}
                            />
                          ))}
                        </Flex>
                      ))}
                    </Flex>
                  ),
                },
              ]}
            />
          )}
        </Flex>
      )}
    </Drawer>
  );
}
