export type BeijingTimePreset =
  | 'locale'
  | 'dateTimeMinutes'
  | 'dateTimeSeconds'
  | 'dateTimeMillis';

export interface FormatBeijingTimeOptions {
  invalidFallback?: string;
  epochSeconds?: boolean;
}

const PRESET_OPTIONS: Record<BeijingTimePreset, Intl.DateTimeFormatOptions> = {
  locale: {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  },
  dateTimeMinutes: {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  },
  dateTimeSeconds: {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  },
  dateTimeMillis: {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  },
};

export function formatBeijingTime(
  value?: string | number | null,
  preset: BeijingTimePreset = 'dateTimeSeconds',
  options?: FormatBeijingTimeOptions,
): string {
  if (value === undefined || value === null || value === '' || value === 0) {
    return '—';
  }
  const ms = options?.epochSeconds
    ? typeof value === 'number'
      ? value * 1000
      : Date.parse(value)
    : new Date(value).getTime();
  if (!Number.isFinite(ms) || (options?.epochSeconds && ms <= 0)) {
    return options?.invalidFallback ?? String(value);
  }
  return new Date(ms).toLocaleString('zh-CN', PRESET_OPTIONS[preset]);
}
