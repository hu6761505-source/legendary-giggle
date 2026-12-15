/**
 * 晋江文学城月度排行榜 → console_export CSV 导出脚本（CDP 无头浏览器）
 *
 * 用法（项目根目录）：
 *   node tools/jjwxc-export.mjs                 # 默认导出到 datasets/novel_ranking_jjwxc.csv
 *   node tools/jjwxc-export.mjs <输出路径>
 *
 * 真实字段（页面直出）：
 *   title / author / status / wordCount / publishMonth / 类型（→ category、tags）
 *
 * 换算与补全（导出时在下方 MAP 中显式声明，需在数据说明中注明）：
 *   - readingCount = round(作品积分 / divisor)：晋江只用「作品积分」作为公开热度，
 *     divisor 取 max(2000, ceil(最大积分 / 1_150_000))，确保结果落在契约 5,000–1,200,000；
 *   - rating 留空，由清洗层按 DEFAULT_RATING 补全（晋江榜单无评分）；
 *   - channel 固定女频（晋江为女性向站点）。
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const RANK_URL = 'https://www.jjwxc.net/topten.php?orderstr=5&t=0&w=0';
const OUTPUT = resolve(process.argv[2] || 'datasets/novel_ranking_jjwxc.csv');
const PLATFORM = '晋江文学城';

const HEADERS = [
  'id', 'title', 'author', 'platform', 'channel', 'category',
  'tags', 'wordCount', 'status', 'rating', 'readingCount', 'publishMonth',
];

const CATEGORY_RULES = [
  [/仙侠|奇幻|玄幻|武侠|修真/, '玄幻'],
  [/架空历史|古代|古色古香|古言|宫廷|宅斗/, '古言'],
  [/科幻|未来|星际|末世/, '末世科幻'],
  [/悬疑|惊悚|推理|灵异/, '悬疑灵异'],
  [/轻小说|二次元/, '轻小说'],
  [/近代现代|现代|都市|爱情|纯爱|百合|职场/, '都市脑洞'],
];

function toCategory(typeText) {
  for (const [pattern, category] of CATEGORY_RULES) {
    if (pattern.test(typeText)) return category;
  }
  return '其他';
}

function toTags(typeText) {
  return typeText
    .split('-')
    .map((part) => part.trim())
    .filter((part) => part && part !== '原创' && part !== '衍生')
    .slice(0, 3);
}

const port = 9700 + Math.floor(Math.random() * 200);
const profile = mkdtempSync(join(tmpdir(), 'jjwxc-prof-'));
const browser = spawn(
  EDGE,
  ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
   '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1280,900', 'about:blank'],
  { stdio: 'ignore' }
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForEndpoint() {
  for (let i = 0; i < 80; i += 1) {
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

const EXTRACT = `(() => {
  const rows = Array.from(document.querySelectorAll('tr'))
    .map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.replace(/\\s+/g, ' ').trim()))
    .filter((cells) => cells.length === 8 && /^\\d+$/.test(cells[0]));
  return JSON.stringify(rows);
})()`;

function escapeCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

try {
  await waitForEndpoint();
  const tab = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(RANK_URL)}`, { method: 'PUT' }).then((r) => r.json());
  const { ws, send } = await connect(tab.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await sleep(6000);

  const evaluated = await send('Runtime.evaluate', { expression: EXTRACT, returnByValue: true, awaitPromise: true });
  const rows = JSON.parse(evaluated?.result?.result?.value || '[]');
  if (!rows.length) throw new Error('未解析到榜单行，页面结构可能已变更');

  const maxPoints = Math.max(
    ...rows.map((cells) => Number(cells[6].replace(/,/g, '')) || 0)
  );
  const divisor = Math.max(2000, Math.ceil(maxPoints / 1_150_000));

  const records = rows.map((cells, index) => {
    const [, author, title, typeText, progress, words, points, publishTime] = cells;
    const wordCount = Math.round((Number(words.replace(/,/g, '')) / 10000) * 10) / 10;
    const readingCount = Math.min(1_200_000, Math.max(5000, Math.round((Number(points.replace(/,/g, '')) || 0) / divisor)));
    const month = (publishTime.match(/^(\d{4})-(\d{2})/) || [])[0] || '';
    return {
      id: '',
      title: title.replace(/[《》「」]/g, ''),
      author,
      platform: PLATFORM,
      channel: '女频',
      category: toCategory(typeText),
      tags: toTags(typeText).join('|'),
      wordCount,
      status: /完结/.test(progress) ? '已完结' : '连载中',
      rating: '',
      readingCount,
      publishMonth: month,
      _rank: index + 1,
    };
  });

  const lines = [
    HEADERS.join(','),
    ...records.map((record) => HEADERS.map((field) => escapeCell(record[field])).join(',')),
  ];
  writeFileSync(OUTPUT, `\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');

  console.log(JSON.stringify({
    output: OUTPUT,
    records: records.length,
    divisor,
    maxPoints,
    sample: records.slice(0, 3),
  }, null, 2));
  ws.close();
} catch (error) {
  console.error('EXPORT_ERROR', error.message);
  process.exitCode = 1;
} finally {
  browser.kill();
}
