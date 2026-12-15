/**
 * 6 平台统一视觉标识：低饱和色板（风格一致、彼此可区分）+ 移动端简称。
 * 未收录的平台按字符串哈希落到兜底色，保证新增数据源不会出现无色/崩溃。
 */

export interface PlatformTheme {
  /** 该平台在图表中的主色 */
  color: string;
  /** 移动端窄屏使用的简称 */
  short: string;
}

const PLATFORM_THEMES: Record<string, PlatformTheme> = {
  番茄: { color: '#f97316', short: '番茄' },
  番茄小说: { color: '#f97316', short: '番茄' },
  起点中文网: { color: '#475569', short: '起点' },
  晋江文学城: { color: '#e11d48', short: '晋江' },
  七猫免费小说: { color: '#d97706', short: '七猫' },
  纵横中文网: { color: '#0f766e', short: '纵横' },
  SF轻小说: { color: '#7c3aed', short: 'SF' },
};

const FALLBACK_COLORS = ['#64748b', '#0ea5e9', '#a855f7', '#14b8a6', '#f43f5e', '#eab308'];

export function platformTheme(platform: string): PlatformTheme {
  const known = PLATFORM_THEMES[platform];
  if (known) return known;

  let hash = 0;
  for (const char of platform) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return {
    color: FALLBACK_COLORS[hash % FALLBACK_COLORS.length],
    short: platform.slice(0, 3),
  };
}

export function platformColor(platform: string): string {
  return platformTheme(platform).color;
}

export function platformShort(platform: string): string {
  return platformTheme(platform).short;
}
