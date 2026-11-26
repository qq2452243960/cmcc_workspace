import { TeamOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Empty, Flex, Row, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { useState } from 'react';
import {
  checkCheckinTeamAwards,
  joinCheckinTeams,
  previewCheckinTeams,
} from '../../api/checkin';
import type {
  CheckinStatusResponse,
  CheckinTeamPreviewAccount,
} from '../../api/checkin';

const { Text } = Typography;

interface TeamDisplayCard {
  key: string;
  title: string;
  detail: string;
  members: string[];
}

export interface TeamsTabProps {
  teamAwards?: CheckinStatusResponse['team_awards'];
  onAfterAwardCheck: () => Promise<void>;
}

export function TeamsTab({ teamAwards, onAfterAwardCheck }: TeamsTabProps) {
  const [working, setWorking] = useState(false);
  const [awarding, setAwarding] = useState(false);
  const [planId, setPlanId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [feedbackType, setFeedbackType] = useState<'info' | 'success' | 'error'>('info');
  const [cards, setCards] = useState<TeamDisplayCard[]>([]);
  const [accountRows, setAccountRows] = useState<CheckinTeamPreviewAccount[]>([]);

  const handlePreview = async () => {
    if (working) return;
    setWorking(true);
    setPlanId(null);
    setFeedbackType('info');
    setFeedback('正在查询各共享账号的官方组团状态…');
    try {
      const result = await previewCheckinTeams();
      setPlanId(result.plan_id);
      setCards(
        result.groups.map((group, idx) => {
          const [leader, ...members] = group.accounts;
          const leaderName = leader?.name ?? '—';
          let detail = '';
          if (group.existing && leader) {
            detail = `现有 ${leader.members ?? 0} 人 · ${leader.signed ?? 0} / ${group.goal} 次 · 拟加入 ${members.length} 人`;
          } else {
            const known = group.accounts.every((a) => a.month_count != null);
            const est = known
              ? ` · 预计合计 ${group.accounts.reduce((s, a) => s + (a.month_count ?? 0), 0)} 次`
              : '';
            detail = `${group.accounts.length} 人 · 目标 ${group.goal} 次${est}`;
          }
          return {
            key: `preview-${idx}`,
            title: `第 ${idx + 1} 团 · ${group.existing ? '加入现有团 · ' : ''}团长 ${leaderName}`,
            detail,
            members: members.map((m) => m.name),
          };
        }),
      );
      setAccountRows(result.accounts);
      setFeedbackType(result.plan_id ? 'info' : 'success');
      setFeedback(
        result.plan_id
          ? `已排出 ${result.groups.length} 团。确认后将向官方提交入团，本月内不能退团或换人。`
          : '当前没有可提交的组队方案，可在下方查看各账号状态。',
      );
    } catch (error) {
      setFeedbackType('error');
      setFeedback(error instanceof Error ? error.message : '组团查询失败。');
    } finally {
      setWorking(false);
    }
  };

  const handleJoin = async () => {
    if (!planId || working) return;
    setWorking(true);
    setFeedbackType('info');
    setFeedback('正在按预览名单组队，请等待官方结果…');
    try {
      const result = await joinCheckinTeams(planId);
      setCards(
        result.groups.map((group, idx) => {
          const members = group.members.map((item) => `${item.account.name} · ${item.message}`);
          const skipped = group.planned_count - group.members.length;
          if (skipped > 0) members.push(`${skipped} 个账号未提交`);
          const st = group.status;
          const detail = st?.members
            ? `${st.message ?? ''} · ${st.members} 人 · ${st.signed ?? 0} / ${st.goal ?? 0} 次`
            : group.message || st?.message || '等待官方更新进度';
          return {
            key: `join-${idx}`,
            title: `第 ${idx + 1} 团 · ${group.existing ? '加入现有团 · ' : ''}团长 ${group.leader.name}`,
            detail,
            members,
          };
        }),
      );
      const joined = result.groups.reduce(
        (sum, group) => sum + group.members.filter((m) => m.joined).length,
        0,
      );
      setAccountRows([]);
      setFeedbackType('success');
      setFeedback(`官方确认 ${joined} 个队员入团。可再次查询查看最新团队进度。`);
    } catch (error) {
      setFeedbackType('error');
      setFeedback(error instanceof Error ? error.message : '组队提交失败。');
    } finally {
      setPlanId(null);
      setWorking(false);
    }
  };

  const handleAwardCheck = async () => {
    if (awarding) return;
    setAwarding(true);
    setFeedbackType('info');
    setFeedback('正在检查本月的组团奖励…');
    try {
      const res = await checkCheckinTeamAwards();
      setFeedbackType('success');
      setFeedback(
        res.queued
          ? `已安排 ${res.queued} 个账号检查，符合资格时自动领取。`
          : '当前没有需要另行检查的账号。',
      );
      await onAfterAwardCheck();
    } catch (error) {
      setFeedbackType('error');
      setFeedback(error instanceof Error ? error.message : '奖励检查失败。');
    } finally {
      setAwarding(false);
    }
  };

  const awardSummary = teamAwards
    ? `达标自动领奖 · 本月已领 ${teamAwards.claimed} 个账号${
        teamAwards.checking ? ` · 正在检查 ${teamAwards.checking} 个` : ''
      }${teamAwards.unconfirmed ? ` · ${teamAwards.unconfirmed} 个待核实` : ''}`
    : '每日签到后核对，达标自动领奖。';

  const accountColumns: TableColumnsType<CheckinTeamPreviewAccount> = [
    { title: '账号', dataIndex: 'name', key: 'name', width: 160 },
    {
      title: '组团状态',
      key: 'detail',
      render: (_, row) => {
        const progress = row.members ? ` · ${row.members} 人 · ${row.signed ?? 0} / ${row.goal ?? 0} 次` : '';
        const prize = row.award ? ` · ${row.award}` : '';
        const closed = [3, 4, 5, 6].includes(row.status ?? -1) ? ' · 达标后停止入团' : '';
        return `${row.message}${progress}${prize}${closed}`;
      },
    },
  ];

  return (
    <Flex vertical gap={12}>
      <Flex align="center" justify="space-between" wrap gap={8}>
        <Space size={8} wrap>
          <TeamOutlined />
          <Text>{awardSummary}</Text>
        </Space>
        <Space wrap>
          <Button loading={working} onClick={() => void handlePreview()}>
            查询并预览
          </Button>
          <Button loading={awarding} onClick={() => void handleAwardCheck()}>
            立即检查领奖
          </Button>
          {planId && (
            <Button type="primary" loading={working} onClick={() => void handleJoin()}>
              确认组队
            </Button>
          )}
        </Space>
      </Flex>

      {feedback && <Alert type={feedbackType} showIcon title={feedback} />}

      {cards.length > 0 && (
        <Row gutter={[12, 12]}>
          {cards.map((card) => (
            <Col key={card.key} xs={24} md={12}>
              <Card size="small" title={card.title}>
                <Flex vertical gap={8}>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {card.detail}
                  </Text>
                  {card.members.length > 0 && (
                    <Flex gap={6} wrap>
                      {card.members.map((m, idx) => (
                        <Tag key={idx} variant="filled">
                          {m}
                        </Tag>
                      ))}
                    </Flex>
                  )}
                </Flex>
              </Card>
            </Col>
          ))}
        </Row>
      )}

      {accountRows.length > 0 ? (
        <Table
          rowKey="_rowKey"
          size="small"
          columns={accountColumns}
          dataSource={accountRows.map((row, idx) => ({
            ...row,
            _rowKey: `${row.id ?? row.name}-${idx}`,
          }))}
          pagination={false}
        />
      ) : (
        cards.length === 0 && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="点击“查询并预览”查看各共享账号的本月组团方案。"
          />
        )
      )}
    </Flex>
  );
}
