import { useCallback, useRef, useState } from 'react';
import { fetchNetworkStatusFull, saveNetworkSettings } from '../../api/platforms';
import type { NetworkStatusFull } from '../../api/platforms';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';

export interface NetworkFeedback {
  type: 'success' | 'error';
  text: string;
  urls?: string[];
}

export function usePlatformNetwork() {
  const [network, setNetwork] = useState<NetworkStatusFull | null>(null);
  const [netIpv4, setNetIpv4] = useState(false);
  const [netIpv6, setNetIpv6] = useState(false);
  const [netCustom, setNetCustom] = useState(false);
  const [netPort, setNetPort] = useState<number>(5500);
  const [netAddresses, setNetAddresses] = useState<string[]>([]);
  const [netPortEdited, setNetPortEdited] = useState(false);
  const [netSaving, setNetSaving] = useState(false);
  const [netFeedback, setNetFeedback] = useState<NetworkFeedback | null>(null);
  const netDirtyRef = useRef(false);

  const refreshNetwork = useRefreshQueue<boolean | undefined>(async (force) => {
    try {
      const data = await fetchNetworkStatusFull(Boolean(force));
      setNetwork(data);
      if (!netDirtyRef.current) {
        setNetIpv4(data.settings.ipv4);
        setNetIpv6(data.settings.ipv6);
        setNetCustom(data.settings.custom);
        setNetAddresses(data.settings.addresses);
        setNetPort(data.port);
      }
    } catch (error) {
      setNetFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '网络设置读取失败。',
      });
    }
  });

  const setIpv4 = useCallback((checked: boolean) => {
    netDirtyRef.current = true;
    setNetIpv4(checked);
  }, []);

  const setIpv6 = useCallback((checked: boolean) => {
    netDirtyRef.current = true;
    setNetIpv6(checked);
  }, []);

  const setPort = useCallback((value: number | null) => {
    if (typeof value === 'number') {
      netDirtyRef.current = true;
      setNetPortEdited(true);
      setNetPort(value);
    }
  }, []);

  const setCustom = useCallback(
    (checked: boolean) => {
      netDirtyRef.current = true;
      setNetCustom(checked);
      if (checked && netAddresses.length === 0 && network && !network.settings.custom) {
        const defaults = network.addresses
          .filter(
            (row) =>
              row.available
              && ((row.family === 'ipv4' && netIpv4) || (row.family === 'ipv6' && netIpv6)),
          )
          .map((row) => row.address);
        setNetAddresses(defaults);
      }
    },
    [netAddresses.length, network, netIpv4, netIpv6],
  );

  const toggleAddress = useCallback((address: string, checked: boolean) => {
    netDirtyRef.current = true;
    setNetAddresses((prev) =>
      checked ? [...new Set([...prev, address])] : prev.filter((item) => item !== address),
    );
  }, []);

  const handleSaveNetwork = useCallback(async () => {
    if (!network?.managed || netSaving) return;
    setNetSaving(true);
    setNetFeedback(null);
    try {
      const payload: {
        ipv4: boolean;
        ipv6: boolean;
        custom: boolean;
        addresses: string[];
        port?: number;
      } = {
        ipv4: netIpv4,
        ipv6: netIpv6,
        custom: netCustom,
        addresses: netAddresses,
      };
      if (network.port_editable && netPortEdited) {
        if (!Number.isInteger(netPort) || netPort < 1 || netPort > 65535) {
          throw new Error('端口请输入 1 至 65535 的整数。');
        }
        if (
          netPort !== network.port
          || (network.settings.port !== undefined && netPort !== network.settings.port)
        ) {
          payload.port = netPort;
        }
      }
      const res = await saveNetworkSettings(payload);
      netDirtyRef.current = false;
      setNetPortEdited(false);
      setNetwork(res);
      setNetIpv4(res.settings.ipv4);
      setNetIpv6(res.settings.ipv6);
      setNetCustom(res.settings.custom);
      setNetAddresses(res.settings.addresses);
      setNetPort(res.port);

      if (res.port_changed && payload.port === res.port) {
        const target = new URL(window.location.href);
        target.port = String(res.port);
        const currentAddr = res.addresses.find((row) => {
          try {
            return new URL(row.url).hostname === target.hostname;
          } catch {
            return false;
          }
        });
        if (currentAddr && !currentAddr.listening) {
          const urls = [...(res.listening.ipv4 ?? []), ...(res.listening.ipv6 ?? [])];
          setNetFeedback({
            type: 'success',
            text: '监听已重启。当前地址未启用，请使用以下可用访问地址：',
            urls: urls.length > 0 ? urls : res.local,
          });
          return;
        }
        if (window.sessionStorage.getItem('desktop-client') === '1') {
          target.searchParams.set('desktop', '1');
        }
        window.location.replace(target.href);
        return;
      }
      setNetFeedback({ type: 'success', text: res.message || '网络监听设置已保存。' });
    } catch (error) {
      setNetFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '保存监听设置失败。',
      });
    } finally {
      setNetSaving(false);
    }
  }, [network, netSaving, netIpv4, netIpv6, netCustom, netAddresses, netPortEdited, netPort]);

  const missingCustomAddrs = (network?.unavailable ?? []).filter((addr) =>
    netAddresses.includes(addr),
  );
  const netWarning =
    network?.warning
    || network?.address_warning
    || (netCustom && missingCustomAddrs.length > 0
      ? `所选地址暂不可用，已关联的网卡恢复后会自动更新：${missingCustomAddrs.join('、')}`
      : '');

  return {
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
  };
}

export type PlatformNetworkState = ReturnType<typeof usePlatformNetwork>;
