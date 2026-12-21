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
  '新加坡',
  '比利时',
  '荷兰',
  '瑞士',
  '奥地利',
  '捷克',
  '匈牙利',
  '葡萄牙',
  '希腊',
  '挪威',
  '芬兰',
  '冰岛',
  '罗马尼亚',
  '保加利亚',
  '乌克兰',
  '克罗地亚',
  '塞尔维亚',
  '斯洛文尼亚',
  '斯洛伐克',
  '爱沙尼亚',
  '拉脱维亚',
  '立陶宛',
  '卢森堡',
  '马耳他',
  '塞浦路斯',
  '白俄罗斯',
  '阿尔巴尼亚',
  '波黑',
  '北马其顿',
  '印度尼西亚',
  '马来西亚',
  '菲律宾',
  '越南',
  '巴基斯坦',
  '孟加拉国',
  '斯里兰卡',
  '尼泊尔',
  '智利',
  '哥伦比亚',
  '秘鲁',
  '古巴',
  '乌拉圭',
  '委内瑞拉',
  '南非',
  '埃及',
  '尼日利亚',
  '摩洛哥',
  '突尼斯',
  '阿尔及利亚',
  '以色列',
  '沙特阿拉伯',
  '阿联酋',
  '卡塔尔',
  '约旦',
  '科威特',
  '格鲁吉亚',
  '亚美尼亚',
  '阿塞拜疆',
  '哈萨克斯坦',
  '乌兹别克斯坦',
  '蒙古',
  '柬埔寨',
  '缅甸',
  '老挝',
  '文莱',
  '其他',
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
  比利时: '欧美',
  荷兰: '欧美',
  瑞士: '欧美',
  奥地利: '欧美',
  捷克: '欧美',
  匈牙利: '欧美',
  葡萄牙: '欧美',
  希腊: '欧美',
  挪威: '欧美',
  芬兰: '欧美',
  冰岛: '欧美',
  罗马尼亚: '欧美',
  保加利亚: '欧美',
  乌克兰: '欧美',
  克罗地亚: '欧美',
  塞尔维亚: '欧美',
  斯洛文尼亚: '欧美',
  斯洛伐克: '欧美',
  爱沙尼亚: '欧美',
  拉脱维亚: '欧美',
  立陶宛: '欧美',
  卢森堡: '欧美',
  马耳他: '欧美',
  塞浦路斯: '欧美',
  白俄罗斯: '欧美',
  阿尔巴尼亚: '欧美',
  波黑: '欧美',
  北马其顿: '欧美',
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
  印度尼西亚: '其他地区',
  马来西亚: '其他地区',
  菲律宾: '其他地区',
  越南: '其他地区',
  巴基斯坦: '其他地区',
  孟加拉国: '其他地区',
  斯里兰卡: '其他地区',
  尼泊尔: '其他地区',
  智利: '其他地区',
  哥伦比亚: '其他地区',
  秘鲁: '其他地区',
  古巴: '其他地区',
  乌拉圭: '其他地区',
  委内瑞拉: '其他地区',
  南非: '其他地区',
  埃及: '其他地区',
  尼日利亚: '其他地区',
  摩洛哥: '其他地区',
  突尼斯: '其他地区',
  阿尔及利亚: '其他地区',
  以色列: '其他地区',
  沙特阿拉伯: '其他地区',
  阿联酋: '其他地区',
  卡塔尔: '其他地区',
  约旦: '其他地区',
  科威特: '其他地区',
  格鲁吉亚: '其他地区',
  亚美尼亚: '其他地区',
  阿塞拜疆: '其他地区',
  哈萨克斯坦: '其他地区',
  乌兹别克斯坦: '其他地区',
  蒙古: '其他地区',
  柬埔寨: '其他地区',
  缅甸: '其他地区',
  老挝: '其他地区',
  文莱: '其他地区',
  其他: '其他地区',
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
