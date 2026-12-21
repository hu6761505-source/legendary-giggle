/**
 * 5 大电影平台统一视觉标识：低饱和色板（风格一致、彼此可区分）+ 移动端简称。
 * 未收录的平台按字符串哈希落到兜底色，保证新增数据源不会出现无色/崩溃。
 */

export interface PlatformTheme {
  /** 该平台在图表中的主色 */
  color: string;
  /** 移动端窄屏使用的简称 */
  short: string;
}

const PLATFORM_THEMES: Record<string, PlatformTheme> = {
  豆瓣电影: { color: '#0f766e', short: '豆瓣' },
  猫眼电影: { color: '#ef4444', short: '猫眼' },
  淘票票: { color: '#f97316', short: '淘票票' },
  IMDb: { color: '#d97706', short: 'IMDb' },
  TMDb: { color: '#334155', short: 'TMDb' },
  MovieLens: { color: '#2563eb', short: 'ML' },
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
