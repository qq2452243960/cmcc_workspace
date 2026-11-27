import {
  Alert,
  Button,
  Card,
  Checkbox,
  Flex,
  InputNumber,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import type { PlatformNetworkState } from './usePlatformNetwork';

const { Text } = Typography;

export interface PlatformNetworkTabProps {
  networkState: PlatformNetworkState;
}

export function PlatformNetworkTab({ networkState }: PlatformNetworkTabProps) {
  const {
    network,
    netIpv4,
    netIpv6,
    netCustom,
    netPort,
    netAddresses,
    netSaving,
    netFeedback,
    netWarning,
    refreshNetwork,
    setIpv4,
    setIpv6,
    setPort,
    setCustom,
    toggleAddress,
    handleSaveNetwork,
  } = networkState;

  return (
    <Flex vertical gap={14} style={{ maxWidth: 740 }}>
      <Text type="secondary">
        {!network
          ? '正在读取监听状态…'
          : !network.managed
            ? '当前监听由运行环境控制。'
            : network.applying
              ? '正在更新监听 · 无需重启'
              : `当前端口 ${network.port} · IPv4 ${(network.active ?? network.settings).ipv4 ? '对外开启' : '仅本机'} · IPv6 ${(network.active ?? network.settings).ipv6 ? '对外开启' : '仅本机'}`}
      </Text>

      <Flex gap={24} wrap>
        <Space>
          <Switch
            checked={netIpv4}
            disabled={netSaving || !network?.managed}
            aria-label="IPv4 对外监听"
            onChange={setIpv4}
          />
          <span>IPv4 对外监听</span>
        </Space>
        <Space>
          <Switch
            checked={netIpv6}
            disabled={netSaving || !network?.managed}
            aria-label="IPv6 对外监听"
            onChange={setIpv6}
          />
          <span>IPv6 对外监听</span>
        </Space>
      </Flex>

      <Flex align="center" gap={12} wrap>
        <label htmlFor="network-port-input">
          <Text>服务端口</Text>
        </label>
        <InputNumber
          id="network-port-input"
          min={1}
          max={65535}
          precision={0}
          disabled={netSaving || !network?.port_editable}
          value={netPort}
          onChange={setPort}
        />
        <Text type="secondary" style={{ fontSize: 12 }}>
          修改并保存后，自动重启监听并跳转新端口。
        </Text>
      </Flex>

      <Checkbox
        checked={netCustom}
        disabled={netSaving || !network?.managed}
        onChange={(event) => setCustom(event.target.checked)}
      >
        自定义监听地址（勾选地址后自动跟随所属网卡 IP 变化）
      </Checkbox>

      {netWarning && <Alert type="warning" showIcon title={netWarning} />}

      {netFeedback && (
        <Alert
          type={netFeedback.type}
          showIcon
          title={netFeedback.text}
          description={
            netFeedback.urls ? (
              <Space wrap>
                {netFeedback.urls.map((url) => (
                  <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                    {url}
                  </a>
                ))}
              </Space>
            ) : undefined
          }
        />
      )}

      <Space>
        <Button
          type="primary"
          loading={netSaving}
          disabled={!network?.managed}
          onClick={() => void handleSaveNetwork()}
        >
          保存监听设置
        </Button>
        <Button onClick={() => void refreshNetwork(true)}>刷新地址</Button>
      </Space>

      {network && (
        <Flex vertical gap={10}>
          <Card size="small" title="本机 · 始终保留">
            <Space wrap>
              {network.local.map((url) => (
                <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                  {url}
                </a>
              ))}
            </Space>
          </Card>

          {(['ipv4', 'ipv6'] as const).map((fam) => {
            const list = network.addresses.filter((row) => row.family === fam);
            const familyEnabled = fam === 'ipv4' ? netIpv4 : netIpv6;
            return (
              <Card key={fam} size="small" title={fam.toUpperCase()}>
                {list.length === 0 ? (
                  <Text type="secondary">未检测到可用地址</Text>
                ) : (
                  <Flex vertical gap={8}>
                    {list.map((row) => {
                      const checked = netCustom
                        ? netAddresses.includes(row.address)
                        : row.available && familyEnabled;
                      return (
                        <Checkbox
                          key={row.address}
                          checked={checked}
                          disabled={
                            netSaving || !network.managed || !netCustom || !familyEnabled
                          }
                          onChange={(event) => toggleAddress(row.address, event.target.checked)}
                        >
                          <Space size={8} wrap>
                            <a href={row.url} target="_blank" rel="noopener noreferrer">
                              {row.url}
                            </a>
                            <Tag
                              color={row.listening ? 'success' : 'default'}
                              variant="filled"
                            >
                              {row.interface_name ? `${row.interface_name} · ` : ''}
                              {!row.available
                                ? '等待网卡恢复'
                                : row.listening
                                  ? '当前监听'
                                  : '当前未监听'}
                            </Tag>
                          </Space>
                        </Checkbox>
                      );
                    })}
                  </Flex>
                )}
              </Card>
            );
          })}
        </Flex>
      )}
    </Flex>
  );
}
