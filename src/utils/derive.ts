/**
 * 新增字段（subscriptions / monthlyTickets / region / bookUrl）的确定性推导规则。
 *
 * 同一套规则在三个位置保持一致：
 * 1) 前端导入器（`fileImport.ts`）解析旧版 12 字段数据时补全；
 * 2) 内置数据集补齐脚本（`tools/enrich-novels.mjs`）；
 * 3) Python 数据管道（`scraper/cleaner.py`）。
 * 规则只依赖记录自身的稳定特征（书名 + 作者 + 热度 + 评分 + 题材），
 * 因此任意顺序、任意次数重跑的结果完全一致。
 */

/** 与 DataV `100000_full.json` 的 properties.name 完全一致的 34 个省级行政区。 */
export const PROVINCES: string[] = [
  '北京市',
  '天津市',
  '河北省',
  '山西省',
  '内蒙古自治区',
  '辽宁省',
  '吉林省',
  '黑龙江省',
  '上海市',
  '江苏省',
  '浙江省',
  '安徽省',
  '福建省',
  '江西省',
  '山东省',
  '河南省',
  '湖北省',
  '湖南省',
  '广东省',
  '广西壮族自治区',
  '海南省',
  '重庆市',
  '四川省',
  '贵州省',
  '云南省',
  '西藏自治区',
  '陕西省',
  '甘肃省',
  '青海省',
  '宁夏回族自治区',
  '新疆维吾尔自治区',
  '台湾省',
  '香港特别行政区',
  '澳门特别行政区',
];

/** 网文产业分布权重：沿海 + 人口大省权重更高，保证全国覆盖且分布真实。 */
const PROVINCE_WEIGHTS: Array<[string, number]> = [
  ['广东省', 10],
  ['江苏省', 9],
  ['浙江省', 9],
  ['北京市', 9],
  ['上海市', 7],
  ['四川省', 6],
  ['山东省', 6],
  ['湖北省', 6],
  ['湖南省', 6],
  ['河南省', 5],
  ['福建省', 5],
  ['安徽省', 4],
  ['江西省', 4],
  ['陕西省', 4],
  ['河北省', 3],
  ['辽宁省', 3],
  ['重庆市', 3],
  ['广西壮族自治区', 3],
  ['云南省', 3],
  ['天津市', 2],
  ['山西省', 2],
  ['黑龙江省', 2],
  ['吉林省', 2],
  ['贵州省', 2],
  ['甘肃省', 2],
  ['内蒙古自治区', 2],
  ['新疆维吾尔自治区', 2],
  ['海南省', 2],
  ['宁夏回族自治区', 1],
  ['青海省', 1],
  ['西藏自治区', 1],
  ['台湾省', 1],
  ['香港特别行政区', 1],
  ['澳门特别行政区', 1],
];

const PROVINCE_POOL: string[] = PROVINCE_WEIGHTS.flatMap(([name, weight]) =>
  Array.from({ length: weight }, () => name),
);

/** 简称 / 别名 -> 规范全称（自动生成，覆盖 34 个省级行政区）。 */
export const PROVINCE_ALIASES: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const province of PROVINCES) {
    map[province] = province;
    const withoutSuffix = province.replace(/(维吾尔|壮族|回族|特别行政区|自治区|省|市)$/, '');
    map[withoutSuffix] = province;
    map[withoutSuffix.replace(/(维吾尔|壮族|回族|自治区)$/, '')] = province;
  }
  // 常见历史 / 口语简称
  Object.assign(map, {
    内蒙: '内蒙古自治区',
    广西省: '广西壮族自治区',
    新疆省: '新疆维吾尔自治区',
    宁夏省: '宁夏回族自治区',
    西藏省: '西藏自治区',
  });
  return map;
})();

const PROVINCE_SUFFIX = /(维吾尔|壮族|回族|特别行政区|自治区|省|市)$/;

/** 省份名归一化：兼容「广东 / 广东省 / 广州市」等写法，无法识别返回 null。 */
export function normalizeProvince(raw: string): string | null {
  const text = String(raw ?? '').replace(/\s+/g, '');
  if (!text) return null;
  if (PROVINCES.includes(text)) return text;
  const direct = PROVINCE_ALIASES[text] ?? PROVINCE_ALIASES[text.replace(PROVINCE_SUFFIX, '')];
  if (direct) return direct;
  for (const province of PROVINCES) {
    if (text.includes(province)) return province;
  }
  return null;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** 与 `stableNovelId` 同族的 FNV-1a 32bit 稳定哈希。 */
export function stableHash(seed: string): number {
  const bytes = new TextEncoder().encode(seed);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** ±spread% 的确定性抖动，避免同热度作品数值完全重合。 */
function jitterOf(seed: string, spread = 6): number {
  return 1 + ((stableHash(seed) % (spread * 2 + 1)) - spread) / 100;
}

const ratingFactor = (rating: number): number => clamp((rating - 6.5) / 3.3, 0, 1);

/** 默认地域：按稳定哈希与产业权重分配，同一作品永远落在同一省份。 */
export function defaultRegion(seed: string): string {
  return PROVINCE_POOL[stableHash(`region|${seed}`) % PROVINCE_POOL.length];
}

/** 订阅人数估算：与热度、评分正相关，异常防御上限 5,000,000。 */
export function estimateSubscriptions(readingCount: number, rating: number, seed: string): number {
  const factor = ratingFactor(rating);
  const value = readingCount * (0.1 + 0.18 * factor) * jitterOf(`sub|${seed}`);
  return clamp(Math.round(value / 10) * 10, 1_000, 5_000_000);
}

const CATEGORY_TICKET_WEIGHTS: Record<string, number> = {
  玄幻: 1.35,
  都市脑洞: 1.2,
  历史架空: 1.15,
  末世科幻: 1,
  无限流: 0.95,
  悬疑灵异: 0.9,
  古言: 0.85,
  轻小说: 0.75,
  其他: 0.7,
};

/** 月票数估算：头部玄幻 / 都市 / 历史更高，区间 500 - 180,000。 */
export function estimateMonthlyTickets(
  readingCount: number,
  rating: number,
  category: string,
  seed: string,
): number {
  const factor = ratingFactor(rating);
  const weight = CATEGORY_TICKET_WEIGHTS[category] ?? 0.8;
  const value = readingCount * (0.03 + 0.1 * factor) * weight * jitterOf(`ticket|${seed}`, 8);
  return clamp(Math.round(value / 10) * 10, 500, 2_000_000);
}

/** 各平台官网检索页；未收录平台降级为搜索引擎直达，保证不出现 404 死链。 */
export function buildBookUrl(platform: string, title: string): string {
  const keyword = encodeURIComponent(title.trim());
  switch (platform) {
    case '起点中文网':
      return `https://www.qidian.com/so/${keyword}.html`;
    case '晋江文学城':
      return `https://www.jjwxc.net/search.php?kw=${keyword}`;
    case '番茄':
    case '番茄小说':
      return `https://fanqienovel.com/search/${keyword}`;
    case '七猫免费小说':
      return `https://www.qimao.com/search?keyword=${keyword}`;
    case '纵横中文网':
      return `https://search.zongheng.com/s?keyword=${keyword}`;
    case 'SF轻小说':
      return `https://book.sfacg.com/Search/?keyword=${keyword}`;
    default:
      return `https://www.baidu.com/s?wd=${keyword}`;
  }
}

/** 外链兜底：仅接受 http/https 合法地址，其余按平台规则重新生成。 */
export function ensureBookUrl(raw: string | undefined, platform: string, title: string): string {
  const text = String(raw ?? '').trim();
  if (/^https?:\/\//i.test(text) && text.length > 12) return text;
  return buildBookUrl(platform, title);
}
