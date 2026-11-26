import { DesktopOutlined, MoonOutlined, SunOutlined } from '@ant-design/icons';
import { Segmented, Tooltip } from 'antd';
import { useThemeContext } from '../core/providers';
import type { ThemePreference } from '../core/theme';

export interface ThemeSegmentedProps {
  block?: boolean;
  size?: 'small' | 'middle' | 'large';
}

export function ThemeSegmented({ block = true, size = 'small' }: ThemeSegmentedProps) {
  const { preference, systemTheme, setPreference } = useThemeContext();
  const systemLabel = systemTheme === 'dark' ? '深色' : '浅色';

  return (
    <Segmented<ThemePreference>
      aria-label="界面主题"
      block={block}
      size={size}
      value={preference}
      onChange={setPreference}
      options={[
        { value: 'dark', label: '深色', icon: <MoonOutlined />, title: '使用深色主题' },
        {
          value: 'system',
          label: (
            <Tooltip title={`跟随系统（当前${systemLabel}）`}>
              <span>系统</span>
            </Tooltip>
          ),
          icon: <DesktopOutlined />,
          title: `跟随系统（当前${systemLabel}）`,
        },
        { value: 'light', label: '浅色', icon: <SunOutlined />, title: '使用浅色主题' },
      ]}
    />
  );
}
