import { theme as antdTheme } from 'antd';
import type { ThemeConfig } from 'antd';
import type { ResolvedTheme } from './themeBase';

export {
  applyDocumentTheme,
  readStoredPreference,
  readSystemTheme,
  resolveTheme,
  useWorkspaceTheme,
} from './themeBase';
export type { ResolvedTheme, ThemePreference } from './themeBase';

const FONT_FAMILY =
  'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';

export function buildAntdTheme(resolved: ResolvedTheme): ThemeConfig {
  const isDark = resolved === 'dark';
  return {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      fontFamily: FONT_FAMILY,
      borderRadius: 8,
      borderRadiusSM: 6,
      borderRadiusLG: 12,
      colorPrimary: isDark ? '#2563eb' : '#1764ff',
      colorLink: isDark ? '#6ea8ff' : '#1764ff',
      colorLinkHover: isDark ? '#96c2ff' : '#3b82ff',
      colorPrimaryText: isDark ? '#6ea8ff' : '#1764ff',
      colorPrimaryTextHover: isDark ? '#96c2ff' : '#3b82ff',
      colorInfo: isDark ? '#5c9dff' : '#1764ff',
      colorSuccess: isDark ? '#47c998' : '#076f4c',
      colorSuccessBg: isDark ? '#122e27' : '#e8f7f1',
      colorWarning: isDark ? '#f2b857' : '#a85500',
      colorWarningBg: isDark ? '#2e2312' : '#fff5e6',
      colorError: isDark ? '#f5828c' : '#c42b38',
      colorErrorBg: isDark ? '#331920' : '#fff1f2',
      colorBgLayout: isDark ? '#0e1522' : '#f4f6fa',
      colorBgContainer: isDark ? '#151f2e' : '#ffffff',
      colorBgElevated: isDark ? '#1c293d' : '#ffffff',
      colorBorder: isDark ? '#2c3d54' : '#dce4f0',
      colorBorderSecondary: isDark ? '#253449' : '#e6ecf5',
      colorText: isDark ? '#edf3fb' : '#13233d',
      colorTextSecondary: isDark ? '#b9c8dc' : '#44556e',
      colorTextTertiary: isDark ? '#8fa4c0' : '#5c6f89',
      boxShadowSecondary: isDark
        ? '0 10px 28px rgba(0, 0, 0, 0.42), 0 2px 6px rgba(0, 0, 0, 0.28)'
        : '0 10px 28px rgba(15, 29, 54, 0.08), 0 2px 6px rgba(15, 29, 54, 0.04)',
    },
    components: {
      Layout: {
        siderBg: isDark ? '#0b121e' : '#111d30',
        headerBg: isDark ? '#151f2e' : '#ffffff',
        headerHeight: 60,
        bodyBg: isDark ? '#0e1522' : '#f4f6fa',
      },
      Menu: {
        darkItemBg: 'transparent',
        darkSubMenuItemBg: isDark ? 'rgba(7, 13, 23, 0.5)' : 'rgba(9, 17, 30, 0.45)',
        darkItemSelectedBg: isDark ? 'rgba(92, 157, 255, 0.2)' : 'rgba(59, 130, 246, 0.22)',
        darkItemHoverBg: 'rgba(148, 179, 219, 0.12)',
        darkItemColor: '#bdcde0',
        darkItemHoverColor: '#f3f7fd',
        darkItemSelectedColor: '#ffffff',
        collapsedWidth: 64,
        itemHeight: 36,
        itemMarginBlock: 3,
        itemPaddingInline: 12,
        itemBorderRadius: 8,
        subMenuItemBorderRadius: 8,
      },
      Card: {
        headerFontSize: 14,
        headerFontSizeSM: 14,
        headerHeightSM: 44,
        paddingLG: 20,
        borderRadiusLG: 12,
      },
      Table: {
        headerBg: isDark ? '#1a2638' : '#f6f8fc',
        headerColor: isDark ? '#b9c8dc' : '#4a5c76',
        headerBorderRadius: 8,
        rowHoverBg: isDark ? '#1b293e' : '#f4f8ff',
        borderColor: isDark ? '#243347' : '#e8edf5',
        cellPaddingBlockSM: 10,
      },
      Tabs: {
        itemSelectedColor: isDark ? '#78b0ff' : '#1764ff',
        inkBarColor: isDark ? '#5c9dff' : '#1764ff',
      },
      Button: {
        borderRadius: 8,
        borderRadiusSM: 6,
        defaultShadow: 'none',
        primaryShadow: isDark
          ? '0 2px 8px rgba(92, 157, 255, 0.24)'
          : '0 2px 8px rgba(23, 100, 255, 0.22)',
      },
      Tag: {
        borderRadiusSM: 6,
      },
      Segmented: {
        borderRadiusSM: 6,
        borderRadius: 8,
      },
      Alert: {
        borderRadiusLG: 10,
      },
      Drawer: {
        colorBgElevated: isDark ? '#151f2e' : '#ffffff',
      },
      Modal: {
        borderRadiusLG: 14,
      },
    },
  };
}
