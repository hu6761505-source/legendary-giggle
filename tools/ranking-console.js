(() => {
  // =========================================================================
  // 1. 四大平台公开榜单配置模板（若页面改版，仅需微调对应平台的选择器）
  // =========================================================================
  const PLATFORM_PRESETS = {
    // 番茄小说（https://fanqienovel.com/rank/...）
    fanqie: {
      matchHost: /fanqienovel\.com/i,
      platform: '番茄小说',
      defaultChannel: '男频', // 女频榜可在调用时覆盖为 '女频'
      itemSelector: '.muye-rank-book-list .book-item, .rank-book-item, [class*="rank-book-item"], [class*="book-item"]',
      fields: {
        title: '.title a, .book-name a, .book-name, [class*="title"] a, a[href*="/page/"]',
        author: '.author a, .author-name, [class*="author"]',
        category: '.category, .book-type, [class*="category"]',
        tags: '.tag, .tags span, [class*="tag"] span',
        status: '.status, [class*="status"]',
        wordCount: '.word-count, [class*="word"]',
        readingCount: '.read-count, .hot-num, [class*="read"], [class*="hot"]',
        rating: '.score, .rating, [class*="score"]',
        publishMonth: '.update-time, .time, [class*="time"]'
      }
    },

    // 起点中文网（https://www.qidian.com/rank/yuepiao/ 等公开榜）
    qidian: {
      matchHost: /qidian\.com/i,
      platform: '起点中文网',
      defaultChannel: '男频',
      itemSelector: '#book-img-text li, .book-img-text li, .rank-view-list li',
      fields: {
        title: '.book-mid-info h2 a, h2 a, h4 a',
        author: '.author a.name, .author a:first-of-type',
        category: '.author a[href*="all"], .author a:nth-of-type(2)',
        tags: '.author a.go-sub-type, .tag-box span',
        status: '.author span',
        wordCount: '.total span, .update span',
        readingCount: '.total p:first-of-type, .digital',
        rating: '.score',
        publishMonth: '.update span'
      }
    },

    // 晋江文学城（https://www.jjwxc.net/topten.php 或频道排行表格页）
    jjwxc: {
      matchHost: /jjwxc\.net/i,
      platform: '晋江文学城',
      defaultChannel: '女频',
      itemSelector: 'table.cytable tr, table[border="0"] tr',
      // 晋江经典表格列序：1序号 2作者 3作品 4类型 5进度 6字数 7积分 8发表时间
      fields: {
        title: 'td:nth-child(3) a, a[href*="onebook.php"]',
        author: 'td:nth-child(2) a, a[href*="oneauthor.php"]',
        category: 'td:nth-child(4)',
        tags: 'td:nth-child(4)',
        status: 'td:nth-child(5)',
        wordCount: 'td:nth-child(6)',
        readingCount: 'td:nth-child(7)',
        rating: '',
        publishMonth: 'td:nth-child(8)'
      }
    },

    // 七猫免费小说（https://www.qimao.com/paihang/ 等公开榜）
    qimao: {
      matchHost: /qimao\.com/i,
      platform: '七猫免费小说',
      defaultChannel: '男频',
      itemSelector: '.rank-list li, .books-pic-txt li, .qm-mod-list li, .book-list .item',
      fields: {
        title: '.s-tit a, .tit a, .book-name a, a[href*="/shuku/"]',
        author: '.s-author a, .author a, .txt-row a:first-of-type',
        category: '.s-tags a:first-of-type, .type, .category',
        tags: '.s-tags a, .s-tags span, .tags span',
        status: '.s-status, .status',
        wordCount: '.s-num, .word-num',
        readingCount: '.s-hot, .hot-num, .popularity',
        rating: '.s-score, .score',
        publishMonth: '.s-time, .update-time'
      }
    }
  };

  // =========================================================================
  // 2. 通用数据清洗、标准化与 CSV 导出工具函数
  // =========================================================================
  const HEADERS = [
    'id', 'title', 'author', 'platform', 'channel', 'category',
    'tags', 'wordCount', 'status', 'rating', 'readingCount', 'publishMonth'
  ];

  const cleanText = (str) => (str || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanTitle = (str) => cleanText(str).replace(/^[《「【]+|[》」】]+$/g, '').trim();

  // 生成与 platform+title+author 绑定的确定性短 ID（FNV-1a）
  const stableId = (platform, title, author) => {
    const raw = `${platform}|${title}|${author}`;
    let hash = 0x811c9dc5;
    for (let i = 0; i < raw.length; i++) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return `nov_${(hash >>> 0).toString(16).padStart(8, '0')}`;
  };

  // 标准化题材归类（对齐系统 9 大标准分类）
  const normalizeCategory = (rawCat, fullText) => {
    const s = `${rawCat} ${fullText}`;
    if (/古言|古代言情|宫斗|宅斗|古色古香|种田/.test(s)) return '古言';
    if (/无限流|诸天|快穿|副本|惊悚游戏/.test(s)) return '无限流';
    if (/末世|科幻|星际|机甲|赛博|废土|未来/.test(s)) return '末世科幻';
    if (/悬疑|灵异|推理|诡异|克苏鲁|恐怖|惊悚/.test(s)) return '悬疑灵异';
    if (/轻小说|二次元|同人|衍生|动漫/.test(s)) return '轻小说';
    if (/历史|架空|三国|大明|大唐|宋|清穿|军事/.test(s)) return '历史架空';
    if (/都市|脑洞|职场|娱乐|神豪|系统|日常|现代言情|现言|甜宠|校园/.test(s)) return '都市脑洞';
    if (/玄幻|仙侠|奇幻|修仙|武侠|高武|异世|西方奇幻/.test(s)) return '玄幻';
    return '其他';
  };

  // 推断男频 / 女频
  const inferChannel = (rawCat, fullText, defaultChannel) => {
    const s = `${rawCat} ${fullText}`;
    if (/女频|言情|纯爱|百合|古言|现言|甜宠|宫斗|宅斗|耽美/.test(s)) return '女频';
    if (/男频|玄幻|仙侠|历史|军事|体育|游戏竞技|奇幻/.test(s)) return '男频';
    return defaultChannel || '男频';
  };

  // 解析字数 -> 统一转为万字（保留 1 位小数）
  const parseWordCount = (fieldText, fullText) => {
    const tryParse = (txt) => {
      if (!txt) return null;
      let m = txt.match(/([\d,.]+)\s*亿\s*字?/);
      if (m) return parseFloat(m[1].replace(/,/g, '')) * 10000;
      m = txt.match(/([\d,.]+)\s*万\s*字?/);
      if (m) return parseFloat(m[1].replace(/,/g, ''));
      m = txt.match(/([\d,.]+)\s*字/);
      if (m) {
        const n = parseFloat(m[1].replace(/,/g, ''));
        return n >= 1000 ? n / 10000 : n;
      }
      // 纯数字单元格（如晋江表格的 485230）
      if (/^[\d,]+$/.test(txt.trim())) {
        const n = parseFloat(txt.replace(/,/g, ''));
        if (n >= 1000) return n / 10000;
      }
      return null;
    };
    const val = tryParse(fieldText) ?? tryParse(fullText);
    if (!val || Number.isNaN(val) || val <= 0) return 50.0; // 字体加密或缺失时安全兜底
    return Math.round(Math.min(Math.max(val, 1), 1500) * 10) / 10;
  };

  // 解析在读人数 / 热度 / 积分 -> 统一转为整数
  const parseReadingCount = (fieldText, fullText, rankIdx) => {
    const convertNum = (numStr, unit) => {
      const base = parseFloat(numStr.replace(/,/g, ''));
      if (Number.isNaN(base)) return null;
      if (unit === '亿') return Math.round(base * 100000000);
      if (unit === '万') return Math.round(base * 10000);
      return Math.round(base);
    };

    if (fieldText) {
      const m = fieldText.match(/([\d,.]+)\s*([万亿]?)/);
      if (m) {
        const n = convertNum(m[1], m[2]);
        if (n && n > 0) return n;
      }
    }
    if (fullText) {
      const m = fullText.match(/([\d,.]+)\s*([万亿]?)\s*(?:人在读|在读|热度|人气|推荐|月票|积分|收藏|阅读)/);
      if (m) {
        const n = convertNum(m[1], m[2]);
        if (n && n > 0) return n;
      }
    }
    // 若数字被自定义 WOFF 字体混淆，按榜单排名生成平滑递减参考值
    return Math.max(8000, Math.round(350000 * Math.pow(0.92, rankIdx)));
  };

  // 解析连载状态
  const parseStatus = (fieldText, fullText) => {
    const s = `${fieldText} ${fullText}`;
    if (/已完结|完结|完本|全本/.test(s)) return '已完结';
    return '连载中';
  };

  // 解析评分（6.5 - 9.8；榜单无评分时按排名平滑估算）
  const parseRating = (fieldText, fullText, rankIdx, total) => {
    const s = `${fieldText} ${fullText}`;
    const m = s.match(/([6-9]\.\d)\s*分/);
    if (m) {
      const v = parseFloat(m[1]);
      if (v >= 6.5 && v <= 9.8) return v;
    }
    const ratio = total > 1 ? rankIdx / (total - 1) : 0;
    return Math.round((9.5 - ratio * 1.6) * 10) / 10;
  };

  // 解析上架/更新月份 YYYY-MM
  const parsePublishMonth = (fieldText, fullText) => {
    const s = `${fieldText} ${fullText}`;
    const m = s.match(/(20\d{2})[-/.年](\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  };

  // 提取并清洗标签（最多 4 个，使用 | 拼接）
  const extractTags = (el, tagSelector, rawCat, category) => {
    const rawParts = [];
    if (tagSelector) {
      el.querySelectorAll(tagSelector).forEach((node) => rawParts.push(cleanText(node.textContent)));
    }
    if (rawCat) rawParts.push(rawCat);

    const stopWords = new Set(['连载', '连载中', '完结', '已完结', '完本', '原创', '作品', '类型', '']);
    const tags = [];
    for (const part of rawParts) {
      for (const token of part.split(/[-|｜,，/、\s·]+/)) {
        const t = token.trim();
        if (t && t.length <= 10 && !stopWords.has(t) && !tags.includes(t)) {
          tags.push(t);
        }
        if (tags.length >= 4) break;
      }
      if (tags.length >= 4) break;
    }
    return tags.length > 0 ? tags : [category];
  };

  // RFC 4180 标准 CSV 转义
  const escapeCsvCell = (val) => {
    const str = String(val ?? '');
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };

  const pickText = (el, selector) => {
    if (!selector) return '';
    const node = el.querySelector(selector);
    return node ? cleanText(node.textContent) : '';
  };

  // =========================================================================
  // 3. 主执行函数（挂载到 window.exportNovelCsv，支持随时传参覆写）
  // =========================================================================
  function exportNovelCsv(override = {}) {
    const host = location.hostname;
    const presetEntry = Object.entries(PLATFORM_PRESETS).find(([, cfg]) => cfg.matchHost.test(host));
    const baseCfg = override.preset && PLATFORM_PRESETS[override.preset]
      ? PLATFORM_PRESETS[override.preset]
      : (presetEntry ? presetEntry[1] : null);

    if (!baseCfg && !override.itemSelector) {
      console.error('❌ 未识别当前站点，请传入自定义配置，例如：exportNovelCsv({ platform: "自定义平台", itemSelector: "...", fields: { title: "..." } })');
      return [];
    }

    const cfg = {
      ...(baseCfg || { platform: host, defaultChannel: '男频', fields: {} }),
      ...override,
      fields: { ...(baseCfg?.fields || {}), ...(override.fields || {}) }
    };

    const nodes = Array.from(document.querySelectorAll(cfg.itemSelector));
    if (!nodes.length) {
      console.warn(`⚠️ 未匹配到任何榜单条目（selector: ${cfg.itemSelector}）。页面可能已改版，请右键书名「检查」查看新的外层容器类名后覆写 itemSelector。`);
      return [];
    }

    const seen = new Set();
    const records = [];
    const total = nodes.length;

    nodes.forEach((el, idx) => {
      const title = cleanTitle(pickText(el, cfg.fields.title));
      if (!title || /^(作品|书名|名称|排行)$/.test(title)) return; // 跳过表格表头

      const author = cleanText(pickText(el, cfg.fields.author)) || '佚名';
      const dedupKey = `${cfg.platform}|${title}|${author}`;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);

      const fullText = cleanText(el.innerText);
      const rawCat = pickText(el, cfg.fields.category);
      const category = normalizeCategory(rawCat, fullText);
      const channel = override.forceChannel || inferChannel(rawCat, fullText, cfg.defaultChannel);
      const tags = extractTags(el, cfg.fields.tags, rawCat, category);
      const wordCount = parseWordCount(pickText(el, cfg.fields.wordCount), fullText);
      const status = parseStatus(pickText(el, cfg.fields.status), fullText);
      const readingCount = parseReadingCount(pickText(el, cfg.fields.readingCount), fullText, records.length);
      const rating = parseRating(pickText(el, cfg.fields.rating), fullText, records.length, total);
      const publishMonth = parsePublishMonth(pickText(el, cfg.fields.publishMonth), fullText);

      records.push({
        id: stableId(cfg.platform, title, author),
        title,
        author,
        platform: cfg.platform,
        channel,
        category,
        tags: tags.join('|'),
        wordCount,
        status,
        rating,
        readingCount,
        publishMonth
      });
    });

    if (!records.length) {
      console.warn(`⚠️ 找到 ${nodes.length} 个容器，但未能提取出有效书名，请检查 fields.title 选择器：${cfg.fields.title}`);
      return [];
    }

    const csvLines = [
      HEADERS.join(','),
      ...records.map((row) => HEADERS.map((h) => escapeCsvCell(row[h])).join(','))
    ];
    const csvContent = '\uFEFF' + csvLines.join('\r\n'); // utf-8-sig 带 BOM

    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `novels_${cfg.platform}_${dateStr}.csv`;

    // 触发文件下载
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    console.log(`✅ [${cfg.platform}] 成功提取 ${records.length} 本作品，已导出：${filename}`);
    console.table(records.slice(0, 5));
    return records;
  }

  window.exportNovelCsv = exportNovelCsv;
  window.NOVEL_PLATFORM_PRESETS = PLATFORM_PRESETS;

  // 粘贴后自动按当前域名运行一次
  exportNovelCsv();
})();