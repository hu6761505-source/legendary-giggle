/**
 * 电影字段（wishCount / boxOffice / country / movieUrl）的确定性推导规则。
 *
 * 同一套规则在三个位置保持一致：
 * 1) 前端导入器（`fileImport.ts`）解析缺失字段时补全；
 * 2) 内置数据集补齐脚本（`scraper/seed_movies.py`）；
 * 3) Python 数据管道（`scraper/cleaner.py`）。
 * 规则只依赖记录自身的稳定特征（片名 + 导演 + 评价人数 + 评分），
 * 因此任意顺序、任意次数重跑的结果完全一致。
 */

/** 规范制片国家 / 地区中文名（按大区归类）。 */
export const COUNTRIES: string[] = [
  '中国大陆',
  '中国香港',
  '中国台湾',
  '中国澳门',
  '美国',
  '英国',
  '法国',
  '意大利',
  '德国',
  '西班牙',
  '加拿大',
  '澳大利亚',
  '爱尔兰',
  '丹麦',
  '瑞典',
  '波兰',
  '俄罗斯',
  '日本',
  '韩国',
  '印度',
  '泰国',
  '伊朗',
  '土耳其',
  '巴西',
  '墨西哥',
  '阿根廷',
  '新西兰',
  '黎巴嫩',
];

export const COUNTRY_REGION_GROUP: Record<string, string> = {
  中国大陆: '华语',
  中国香港: '华语',
  中国台湾: '华语',
  中国澳门: '华语',
  新加坡: '华语',
  美国: '欧美',
  英国: '欧美',
  法国: '欧美',
  意大利: '欧美',
  德国: '欧美',
  西班牙: '欧美',
  加拿大: '欧美',
  澳大利亚: '欧美',
  爱尔兰: '欧美',
  丹麦: '欧美',
  瑞典: '欧美',
  波兰: '欧美',
  俄罗斯: '欧美',
  日本: '日韩',
  韩国: '日韩',
  印度: '其他地区',
  泰国: '其他地区',
  伊朗: '其他地区',
  土耳其: '其他地区',
  巴西: '其他地区',
  墨西哥: '其他地区',
  阿根廷: '其他地区',
  新西兰: '其他地区',
  黎巴嫩: '其他地区',
};

const COUNTRY_WEIGHTS: Array<[string, number]> = [
  ['中国大陆', 34],
  ['美国', 30],
  ['日本', 12],
  ['英国', 8],
  ['法国', 6],
  ['中国香港', 6],
  ['韩国', 6],
  ['意大利', 4],
  ['德国', 4],
  ['西班牙', 4],
  ['中国台湾', 3],
  ['印度', 3],
  ['加拿大', 3],
  ['澳大利亚', 2],
];

const COUNTRY_POOL: string[] = COUNTRY_WEIGHTS.flatMap(([name, weight]) =>
  Array.from({ length: weight }, () => name),
);

export const COUNTRY_ALIASES: Record<string, string> = {
  中国: '中国大陆',
  大陆: '中国大陆',
  内地: '中国大陆',
  香港: '中国香港',
  台湾: '中国台湾',
  澳门: '中国澳门',
  美国: '美国',
  美国片: '美国',
  USA: '美国',
  UK: '英国',
  英格兰: '英国',
  日本: '日本',
  日本国: '日本',
  韩国: '韩国',
  南韩: '韩国',
  法国: '法国',
  意大利: '意大利',
  德国: '德国',
  西班牙: '西班牙',
  印度: '印度',
  泰国: '泰国',
};

/** 国家 / 地区归一化：兼容中英文别名，无法识别返回 null。 */
export function normalizeCountry(raw: string): string | null {
  const text = String(raw ?? '').replace(/\s+/g, '');
  if (!text) return null;
  if (COUNTRIES.includes(text)) return text;
  if (COUNTRY_ALIASES[text]) return COUNTRY_ALIASES[text];
  for (const country of COUNTRIES) {
    if (text.includes(country)) return country;
  }
  for (const [alias, canonical] of Object.entries(COUNTRY_ALIASES)) {
    if (alias.length >= 2 && text.includes(alias)) return canonical;
  }
  return null;
}

/** 根据规范国家名推导制片大区。 */
export function regionGroupOf(country: string): string {
  const normalized = normalizeCountry(country) ?? country;
  return COUNTRY_REGION_GROUP[normalized] ?? '其他地区';
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** 与 `stableMovieId` 同族的 FNV-1a 32bit 稳定哈希。 */
export function stableHash(seed: string): number {
  const bytes = new TextEncoder().encode(seed);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** ±spread% 的确定性抖动，避免同热度影片数值完全重合。 */
function jitterOf(seed: string, spread = 6): number {
  return 1 + ((stableHash(seed) % (spread * 2 + 1)) - spread) / 100;
}

const ratingFactor = (rating: number): number => clamp((rating - 5.5) / 4.5, 0, 1);

/** 默认国家 / 地区：按稳定哈希与制片权重分配，同一影片永远落在同一国家。 */
export function defaultCountry(seed: string): string {
  return COUNTRY_POOL[stableHash(`country|${seed}`) % COUNTRY_POOL.length];
}

/** 想看 / 收藏人数估算：与评价人数、评分正相关，异常防御上限 5,000,000。 */
export function estimateWishCount(reviewCount: number, rating: number, seed: string): number {
  const factor = ratingFactor(rating);
  const value = reviewCount * (0.16 + 0.22 * factor) * jitterOf(`wish|${seed}`);
  return clamp(Math.round(value / 10) * 10, 500, 5_000_000);
}

const CATEGORY_BOX_OFFICE_WEIGHTS: Record<string, number> = {
  科幻: 1.6,
  动作: 1.5,
  动画: 1.35,
  奇幻: 1.3,
  战争: 1.15,
  犯罪: 1.05,
  剧情: 0.95,
  悬疑: 0.95,
  喜剧: 0.9,
  爱情: 0.85,
  其他: 0.8,
};

/** 票房 / 热度指数估算（单位万元）：头部科幻 / 动作更高，区间 50 - 600,000。 */
export function estimateBoxOffice(
  reviewCount: number,
  rating: number,
  category: string,
  seed: string,
): number {
  const factor = ratingFactor(rating);
  const weight = CATEGORY_BOX_OFFICE_WEIGHTS[category] ?? 0.8;
  const value = reviewCount * (0.04 + 0.12 * factor) * weight * jitterOf(`box|${seed}`, 10);
  return clamp(Math.round(value / 10) * 10, 50, 600_000);
}

/** 各平台检索 / 详情页；未收录平台降级为豆瓣搜索，保证不出现 404 死链。 */
export function buildMovieUrl(platform: string, title: string): string {
  const keyword = encodeURIComponent(title.trim());
  switch (platform) {
    case '豆瓣电影':
      return `https://search.douban.com/movie/subject_search?search_text=${keyword}`;
    case '猫眼电影':
      return `https://www.maoyan.com/query?kw=${keyword}`;
    case '淘票票':
      return `https://www.taopiaopiao.com/search?keyword=${keyword}`;
    case 'IMDb':
      return `https://www.imdb.com/find/?q=${keyword}`;
    case 'TMDb':
      return `https://www.themoviedb.org/search?query=${keyword}`;
    default:
      return `https://search.douban.com/movie/subject_search?search_text=${keyword}`;
  }
}

/** 外链兜底：仅接受 http/https 合法地址，其余按平台规则重新生成。 */
export function ensureMovieUrl(raw: string | undefined, platform: string, title: string): string {
  const text = String(raw ?? '').trim();
  if (/^https?:\/\//i.test(text) && text.length > 12) return text;
  return buildMovieUrl(platform, title);
}
