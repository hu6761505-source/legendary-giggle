#!/usr/bin/env node
/**
 * 内置数据集补齐脚本：为 src/data/novels.json 补全 4 个新增字段
 * （subscriptions / monthlyTickets / region / bookUrl）。
 *
 * 推导规则与前端 `src/utils/derive.ts`、Python `scraper/cleaner.py` 完全一致，
 * 只依赖记录自身的稳定特征，因此脚本可重复执行且结果恒定（幂等）。
 *
 *   node tools/enrich-novels.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = resolve(ROOT, 'src/data/novels.json');

const PROVINCES = [
  '北京市', '天津市', '河北省', '山西省', '内蒙古自治区', '辽宁省', '吉林省', '黑龙江省',
  '上海市', '江苏省', '浙江省', '安徽省', '福建省', '江西省', '山东省', '河南省',
  '湖北省', '湖南省', '广东省', '广西壮族自治区', '海南省', '重庆市', '四川省', '贵州省',
  '云南省', '西藏自治区', '陕西省', '甘肃省', '青海省', '宁夏回族自治区',
  '新疆维吾尔自治区', '台湾省', '香港特别行政区', '澳门特别行政区',
];

const PROVINCE_WEIGHTS = [
  ['广东省', 10], ['江苏省', 9], ['浙江省', 9], ['北京市', 9], ['上海市', 7],
  ['四川省', 6], ['山东省', 6], ['湖北省', 6], ['湖南省', 6], ['河南省', 5],
  ['福建省', 5], ['安徽省', 4], ['江西省', 4], ['陕西省', 4], ['河北省', 3],
  ['辽宁省', 3], ['重庆市', 3], ['广西壮族自治区', 3], ['云南省', 3], ['天津市', 2],
  ['山西省', 2], ['黑龙江省', 2], ['吉林省', 2], ['贵州省', 2], ['甘肃省', 2],
  ['内蒙古自治区', 2], ['新疆维吾尔自治区', 2], ['海南省', 2], ['宁夏回族自治区', 1],
  ['青海省', 1], ['西藏自治区', 1], ['台湾省', 1], ['香港特别行政区', 1], ['澳门特别行政区', 1],
];

const PROVINCE_POOL = PROVINCE_WEIGHTS.flatMap(([name, weight]) => Array.from({ length: weight }, () => name));

const CATEGORY_TICKET_WEIGHTS = {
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

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function stableHash(seed) {
  const bytes = new TextEncoder().encode(seed);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

const jitterOf = (seed, spread = 6) => 1 + ((stableHash(seed) % (spread * 2 + 1)) - spread) / 100;
const ratingFactor = (rating) => clamp((rating - 6.5) / 3.3, 0, 1);

function defaultRegion(seed) {
  return PROVINCE_POOL[stableHash(`region|${seed}`) % PROVINCE_POOL.length];
}

function estimateSubscriptions(readingCount, rating, seed) {
  const value = readingCount * (0.1 + 0.18 * ratingFactor(rating)) * jitterOf(`sub|${seed}`);
  return clamp(Math.round(value / 10) * 10, 1000, 350000);
}

function estimateMonthlyTickets(readingCount, rating, category, seed) {
  const weight = CATEGORY_TICKET_WEIGHTS[category] ?? 0.8;
  const value = readingCount * (0.03 + 0.1 * ratingFactor(rating)) * weight * jitterOf(`ticket|${seed}`, 8);
  return clamp(Math.round(value / 10) * 10, 500, 180000);
}

function buildBookUrl(platform, title) {
  const keyword = encodeURIComponent(String(title).trim());
  switch (platform) {
    case '起点中文网':
      return `https://www.qidian.com/so/${keyword}.html`;
    case '晋江文学城':
      return `https://www.jjwxc.net/search.php?kw=${keyword}`;
    case '番茄小说':
      return `https://fanqienovel.com/search/${keyword}`;
    case '七猫免费小说':
      return `https://www.qimao.com/search?keyword=${keyword}`;
    default:
      return `https://www.baidu.com/s?wd=${keyword}`;
  }
}

const FIELDS = [
  'id', 'title', 'author', 'platform', 'channel', 'category', 'tags', 'wordCount',
  'status', 'rating', 'readingCount', 'publishMonth', 'subscriptions', 'monthlyTickets',
  'region', 'bookUrl',
];

const novels = JSON.parse(readFileSync(TARGET, 'utf8'));

const enriched = novels.map((novel) => {
  const seed = `${novel.title}|${novel.author}`;
  const next = {
    ...novel,
    subscriptions: estimateSubscriptions(novel.readingCount, novel.rating, seed),
    monthlyTickets: estimateMonthlyTickets(novel.readingCount, novel.rating, novel.category, seed),
    region: PROVINCES.includes(novel.region) ? novel.region : defaultRegion(seed),
    bookUrl: /^https?:\/\//i.test(String(novel.bookUrl ?? ''))
      ? novel.bookUrl
      : buildBookUrl(novel.platform, novel.title),
  };
  return Object.fromEntries(FIELDS.map((field) => [field, next[field]]));
});

writeFileSync(TARGET, `${JSON.stringify(enriched, null, 2)}\n`, 'utf8');

const regions = new Set(enriched.map((novel) => novel.region));
const subs = enriched.map((novel) => novel.subscriptions);
const tickets = enriched.map((novel) => novel.monthlyTickets);
console.log(`已补齐 ${enriched.length} 条记录`);
console.log(`覆盖省份：${regions.size} 个`);
console.log(
  `订阅人数：${Math.min(...subs)} - ${Math.max(...subs)} · 月票数：${Math.min(...tickets)} - ${Math.max(...tickets)}`,
);
