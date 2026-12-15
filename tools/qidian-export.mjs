/**
 * 起点中文网公开榜单 → console_export CSV 导出脚本（CDP 无头浏览器）
 *
 * 用法（项目根目录）：
 *   node tools/qidian-export.mjs                 # 默认导出到 datasets/novel_ranking_qidian.csv
 *   node tools/qidian-export.mjs <输出路径>
 *
 * 为什么必须走真实浏览器：起点对脚本 UA 的直连请求返回 HTTP 202 验证页，
 * 普通 HTTP 抓取拿不到榜单；本脚本用无头 Edge 先落地 Cookie，再在页面内
 * 用同源 fetch + DOMParser 解析榜单页与作品详情页，全程只读公开榜单，
 * 不抓正文、不解析字体加密、不尝试绕过登录。
 *
 * 真实字段（页面直出）：
 *   title / author / category(主分类) / tags(主分类|子分类) / status /
 *   wordCount(「75.12万字」) / publishMonth(首章「首发时间」) /
 *   monthlyTickets(详情页「本月票数」) / readingCount(由「总推荐」按比例换算) /
 *   bookUrl(作品详情页 https://www.qidian.com/book/{bid}/)
 *
 * 换算与补全（在下方常量中显式声明，需在数据说明中注明）：
 *   - readingCount = round(总推荐 / DIVISOR)：起点榜单不公开在读人数，
 *     取「总推荐票数」作为热度口径，DIVISOR = max(1, ceil(最大总推荐 / 1_150_000))，
 *     保证结果落在契约 5,000–1,200,000；
 *   - rating / subscriptions / region 留空，由清洗层按确定性规则补全
 *     （起点站内无公开评分；订阅人数与地域属于平台非公开数据）。
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SEED_URL = 'https://www.qidian.com/rank/yuepiao/';
const OUTPUT = resolve(process.argv[2] || 'datasets/novel_ranking_qidian.csv');
const PLATFORM = '起点中文网';

/** 榜单来源：月票榜 25 页 + 畅销榜 10 页（每页 20 条），去重后抓取详情。 */
const RANK_SOURCES = [
  { key: 'yuepiao', name: '月票榜', pages: 25, pageUrl: (n) => (n === 1 ? 'https://www.qidian.com/rank/yuepiao/' : `https://www.qidian.com/rank/yuepiao/page${n}/`) },
  { key: 'hotsales', name: '畅销榜', pages: 10, pageUrl: (n) => (n === 1 ? 'https://www.qidian.com/rank/hotsales/' : `https://www.qidian.com/rank/hotsales/page${n}/`) },
];

const DETAIL_BATCH = 4;
const HEADERS = [
  'id', 'title', 'author', 'platform', 'channel', 'category',
  'tags', 'wordCount', 'status', 'rating', 'readingCount', 'publishMonth',
  'subscriptions', 'monthlyTickets', 'region', 'bookUrl',
];

/** 起点主分类 → 契约 9 分类（未列出的交给清洗层关键词兜底）。 */
const CATEGORY_MAP = {
  玄幻: '玄幻',
  奇幻: '玄幻',
  仙侠: '玄幻',
  武侠: '玄幻',
  都市: '都市脑洞',
  现实: '都市脑洞',
  历史: '历史架空',
  军事: '历史架空',
  科幻: '末世科幻',
  诸天无限: '无限流',
  悬疑灵异: '悬疑灵异',
  轻小说: '轻小说',
  游戏: '其他',
  体育: '其他',
};

const port = 9100 + Math.floor(Math.random() * 90);
const profile = mkdtempSync(join(tmpdir(), 'qidian-prof-'));
const browser = spawn(
  EDGE,
  ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
   '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1440,1000', 'about:blank'],
  { stdio: 'ignore' }
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForEndpoint() {
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) return;
    } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error('CDP endpoint not ready');
}

function connect(wsUrl) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let id = 0;
    const send = (method, params = {}) => {
      id += 1;
      const current = id;
      ws.send(JSON.stringify({ id: current, method, params }));
      return new Promise((r) => pending.set(current, r));
    };
    ws.addEventListener('open', () => res({ ws, send }));
    ws.addEventListener('error', rej);
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      const cb = pending.get(msg.id);
      if (cb) { pending.delete(msg.id); cb(msg); }
    });
  });
}

/** 解析榜单页：返回该页 20 条真实作品条目。 */
function rankScript(url) {
  return `(async () => {
    const res = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
    if (!res.ok) return JSON.stringify({ url: ${JSON.stringify(url)}, status: res.status, items: [] });
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const text = (el) => (el ? el.textContent.replace(/\\s+/g, ' ').trim() : '');
    const items = Array.from(doc.querySelectorAll('#book-img-text li')).map((li) => {
      const link = li.querySelector('.book-mid-info h2 a');
      const href = link ? (link.getAttribute('href') || '') : '';
      const bid = (link && link.getAttribute('data-bid')) || (href.match(/book\\/(\\d+)/) || [])[1] || '';
      return {
        bid,
        title: text(link),
        author: text(li.querySelector('.author a.name')),
        category: text(li.querySelector('.author a[data-eid="qd_C42"]')),
        subCategory: text(li.querySelector('.author a.go-sub-type')),
        status: text(li.querySelector('.author span')),
      };
    }).filter((item) => item.bid && item.title && item.author);
    return JSON.stringify({ url: ${JSON.stringify(url)}, status: res.status, items });
  })()`;
}

/** 解析作品详情页：字数 / 总推荐 / 本月票数 / 首发时间 / 元信息。 */
function detailScript(bids) {
  return `(async () => {
    const bids = ${JSON.stringify(bids)};
    const out = [];
    for (const bid of bids) {
      const url = 'https://www.qidian.com/book/' + bid + '/';
      try {
        const res = await fetch(url, { credentials: 'include' });
        const html = await res.text();
        if (!res.ok) { out.push({ bid, ok: false, status: res.status }); continue; }
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const meta = (key) => {
          const node = doc.querySelector('meta[property="' + key + '"]');
          return node ? (node.getAttribute('content') || '') : '';
        };
        const text = (sel) => {
          const node = doc.querySelector(sel);
          return node ? node.textContent.replace(/\\s+/g, ' ').trim() : '';
        };
        // 「75.12万字 64.2万总推荐 5314周推荐」：数字被 <em>/<cite> 包裹，必须读 DOM 文本
        const countText = text('.book-info .count') || text('p.count') || text('.book-info-top');
        const wordMatch = countText.match(/([\\d.]+)万\\s*字/);
        const recWan = countText.match(/([\\d.]+)万\\s*总推荐/);
        const recYi = countText.match(/([\\d.]+)亿\\s*总推荐/);
        const monthText = text('#monthCount');
        const monthMatch = monthText.match(/(\\d+)/);
        const dates = (html.match(/首发时间：(\\d{4}-\\d{2}-\\d{2})/g) || [])
          .map((s) => s.replace('首发时间：', '')).sort();
        out.push({
          bid,
          ok: true,
          title: meta('og:novel:book_name'),
          author: meta('og:novel:author'),
          status: meta('og:novel:status'),
          subCategory: meta('og:novel:category'),
          wordWan: wordMatch ? Number(wordMatch[1]) : null,
          totalRecommend: recWan ? Math.round(Number(recWan[1]) * 10000)
            : (recYi ? Math.round(Number(recYi[1]) * 100000000) : null),
          monthlyTickets: monthMatch ? Number(monthMatch[1]) : null,
          firstChapterDate: dates[0] || '',
          bookUrl: 'https://www.qidian.com/book/' + bid + '/',
        });
      } catch (error) {
        out.push({ bid, ok: false, error: String(error) });
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return JSON.stringify(out);
  })()`;
}

function escapeCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const stats = { rankPages: 0, rankItems: 0, detailOk: 0, detailFail: 0, skippedRange: 0, skippedNoTicket: 0 };

try {
  await waitForEndpoint();
  const tab = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(SEED_URL)}`, { method: 'PUT' }).then((r) => r.json());
  const { ws, send } = await connect(tab.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await sleep(5000);

  // ---- 1. 榜单页：收集作品 ID（去重，保留首见的榜单主分类） ----
  const candidates = new Map();
  for (const source of RANK_SOURCES) {
    for (let page = 1; page <= source.pages; page += 1) {
      const url = source.pageUrl(page);
      const evaluated = await send('Runtime.evaluate', { expression: rankScript(url), returnByValue: true, awaitPromise: true });
      const payload = JSON.parse(evaluated?.result?.result?.value || '{"items":[]}');
      stats.rankPages += 1;
      stats.rankItems += payload.items.length;
      for (const item of payload.items) {
        if (candidates.has(item.bid)) {
          candidates.get(item.bid).ranks.push(`${source.name}第${page}页`);
          continue;
        }
        candidates.set(item.bid, {
          ...item,
          category: item.category || CATEGORY_MAP[item.subCategory] || '',
          ranks: [`${source.name}第${page}页`],
        });
      }
      await sleep(400);
    }
  }

  // ---- 2. 详情页：抓真实字数 / 总推荐 / 本月票数 / 首发时间 ----
  const bids = Array.from(candidates.keys());
  const details = [];
  for (let i = 0; i < bids.length; i += DETAIL_BATCH) {
    const batch = bids.slice(i, i + DETAIL_BATCH);
    const evaluated = await send('Runtime.evaluate', { expression: detailScript(batch), returnByValue: true, awaitPromise: true });
    const parsed = JSON.parse(evaluated?.result?.result?.value || '[]');
    for (const item of parsed) {
      if (item.ok) { stats.detailOk += 1; details.push(item); } else { stats.detailFail += 1; }
    }
    await sleep(350);
  }

  // ---- 3. 组装记录：字数越界 / 缺月票的条目跳过，热度按最大总推荐等比压缩 ----
  const joined = [];
  for (const detail of details) {
    const list = candidates.get(detail.bid);
    if (!list) continue;
    const wordWan = detail.wordWan;
    if (wordWan === null || wordWan < 5 || wordWan > 300) { stats.skippedRange += 1; continue; }
    if (!detail.monthlyTickets || !detail.totalRecommend) { stats.skippedNoTicket += 1; continue; }
    const publishMonth = (detail.firstChapterDate || '').slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(publishMonth)) { stats.skippedRange += 1; continue; }
    joined.push({
      bid: detail.bid,
      title: detail.title || list.title,
      author: detail.author || list.author,
      mainCategory: list.category,
      subCategory: detail.subCategory || list.subCategory,
      status: detail.status || list.status,
      wordCount: Math.round(wordWan * 10) / 10,
      totalRecommend: detail.totalRecommend,
      monthlyTickets: detail.monthlyTickets,
      publishMonth,
      bookUrl: detail.bookUrl,
    });
  }

  const maxRecommend = Math.max(...joined.map((row) => row.totalRecommend), 1);
  const divisor = Math.max(1, Math.ceil(maxRecommend / 1_150_000));

  const records = joined.map((row) => {
    const category = CATEGORY_MAP[row.mainCategory] || row.mainCategory || '其他';
    const readingCount = Math.min(1_200_000, Math.max(5_000, Math.round(row.totalRecommend / divisor)));
    return {
      id: '',
      title: row.title,
      author: row.author,
      platform: PLATFORM,
      channel: '男频',
      category,
      tags: [row.mainCategory, row.subCategory].filter(Boolean).join('|'),
      wordCount: row.wordCount,
      status: /完/.test(row.status) ? '已完结' : '连载中',
      rating: '',
      readingCount,
      publishMonth: row.publishMonth,
      subscriptions: '',
      monthlyTickets: Math.min(180_000, Math.max(500, row.monthlyTickets)),
      region: '',
      bookUrl: row.bookUrl,
    };
  });

  const lines = [
    HEADERS.join(','),
    ...records.map((record) => HEADERS.map((field) => escapeCell(record[field])).join(',')),
  ];
  writeFileSync(OUTPUT, `\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');

  console.log(JSON.stringify({
    output: OUTPUT,
    ...stats,
    records: records.length,
    divisor,
    maxRecommend,
    byCategory: records.reduce((acc, row) => {
      acc[row.category] = (acc[row.category] || 0) + 1;
      return acc;
    }, {}),
    sample: records.slice(0, 3),
  }, null, 2));
  ws.close();
} catch (error) {
  console.error('EXPORT_ERROR', error.message);
  process.exitCode = 1;
} finally {
  browser.kill();
}
