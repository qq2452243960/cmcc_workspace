import { DesktopOutlined, MoonOutlined, SunOutlined } from '@ant-design/icons';
import { Segmented } from 'antd';
import { useThemeContext } from '../core/providers';
import type { ThemePreference } from '../core/theme';

export interface ThemeSegmentedProps {
  block?: boolean;
  size?: 'small' | 'middle' | 'large';
}

export function ThemeSegmented({ block = true, size = 'small' }: ThemeSegmentedProps) {
  const { preference, setPreference } = useThemeContext();

  return (
    <Segmented<ThemePreference>
      aria-label="界面主题"
      block={block}
      size={size}
      value={preference}
      onChange={setPreference}
      options={[
        { value: 'dark', label: '深色', icon: <MoonOutlined /> },
        { value: 'system', label: '系统', icon: <DesktopOutlined /> },
        { value: 'light', label: '浅色', icon: <SunOutlined /> },
      ]}
    />
  );
}
