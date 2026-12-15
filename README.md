# 网络小说数据可视化系统（Novel Insight Dashboard）

面向网文运营 / 内容研究的单页数据看板：React 18 + TypeScript + Vite + Tailwind + 原生 ECharts，
配套 `scraper/` Python 合规采集与多源清洗管道，前后端共享同一套 16 字段数据契约。

- **看板**：KPI 卡片、5 张可交互图表（题材排行下钻、字数×评分气泡、月度双轴、标签矩形树、平台结构）、
  可搜索 / 排序 / 分页表格、五维雷达详情弹窗、PNG 导出。
- **榜单异动追踪**：内置两期快照差分（新增上榜 / 热度飙升 / 掉出榜单 / 留存），支持点击异动条目下钻作品详情。
- **吸量效率指数**：每万字在读人数（人/万字），表格可排序、可一键筛选「新书黑马」（字数 ≤ 60 万且同题材前 20%），详情弹窗展示相对同题材均值的增幅。
- **远程数据源**：通过 `VITE_*` 环境变量或页头「数据源」热配置拉取远程 `novels.json` / 元信息 / 异动快照；
  断网、超时、CORS、数据损坏时自动无缝降级到内置数据。
- **移动端**：375–430px 竖屏深度适配（筛选栏折叠、图表单列自适应、表格卡片化），扫码即可使用。
- **数据**：内置 90 条完整样本；支持 CSV / JSON 导入与模板下载；Python 管道可产出同契约数据。
- **AI 简报**：本地规则引擎免 Key 可用，也可接入任意 OpenAI 兼容接口。
- **自动化**：GitHub Actions 每日运行「采集 → 三层存储 → 差分 → 质量门禁 → 实质 Diff 校验 → 自动提交」。

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 框架 | React 18 + TypeScript（strict） |
| 构建 | Vite 5 + Rollup 手动分包 |
| 样式 | Tailwind CSS 3.4（自定义 `canvas` 底色与珊瑚色主色） |
| 图表 | 原生 `echarts` 5（自封装 `EChart` 组件，未使用 `echarts-for-react` / `echarts-wordcloud`） |
| 图标 | lucide-react |
| 数据管道 | Python 3.10+ / httpx / BeautifulSoup4 / lxml / pydantic v2 / pytest |

---

## 目录结构

```
.
├── .github/workflows/sync-data.yml   # 每日定时同步 + 质量门禁 + 实质 Diff 校验 + 自动提交
├── .env.example                      # 远程数据源环境变量模板
├── datasets/novel_ranking.csv        # 定时任务数据源（12 字段表头，UTF-8 BOM）
├── index.html
├── vite.config.ts                    # 开发端口、Rollup 手动分包
├── vercel.json                       # Vercel 零配置部署（SPA 重写 + 静态资源缓存）
├── tailwind.config.js
├── data_pipeline/                    # 三层存储
│   ├── raw/<source_id>/<时间戳>/     # 原始快照 + manifest.json（.gitignore 忽略）
│   ├── processed/                    # merged / prev JSONL + quality_report（.gitignore 忽略）
│   └── exported/                     # novels.json / novels.csv / dataset_meta.json / snapshot_diff.json
├── src/
│   ├── App.tsx                       # 页面装配、筛选联动、数据源切换
│   ├── types/novel.ts                # 12 字段契约 + 元信息 / 快照 / 远程配置类型
│   ├── data/                         # novels.json（90 条）/ dataset_meta.json / snapshot_diff.json
│   ├── hooks/useIsMobile.ts          # 断点 <640px 的移动端判定
│   ├── services/novelService.ts      # 远程拉取、Schema 校验、超时熔断、自动降级、热配置
│   ├── utils/
│   │   ├── analytics.ts              # KPI / 图表 / 雷达 / 吸量效率 / 黑马 / 市场洞察
│   │   ├── fileImport.ts             # CSV / JSON 导入、模板下载、稳定 ID
│   │   └── aiAnalyst.ts              # 本地规则引擎 + OpenAI 兼容 SSE
│   └── components/
│       ├── common/                   # EChart 封装、图表卡片、骨架屏、Toast
│       ├── layout/                   # Header（数据源热配置）、FilterBar（移动端折叠）
│       ├── dashboard/                # KPI、榜单异动、五维雷达弹窗、AI 简报抽屉
│       ├── charts/                   # 5 张响应式图表
│       └── table/                    # 桌面表格 + 移动端卡片双视图（含吸量效率）
└── scraper/                          # Python 合规采集与多源清洗管道（详见 scraper/README.md）
    ├── adapters/                     # base / registry / public_ranking / local_html / third_party_csv / console_export
    ├── storage.py                    # LayeredStorage：raw → processed → exported
    ├── diff_engine.py                # 两期快照差分
    ├── pipeline.py                   # 管道编排与质量门禁
    ├── validate_export.py            # 独立质量门禁 CLI
    └── tests/
```

---

## 本地开发与构建

环境要求：Node.js ≥ 18。Python 管道另需 Python ≥ 3.10（见下文）。

```bash
npm install        # 安装依赖
npm run dev        # 开发服务器 http://localhost:5173
npm run typecheck  # 仅类型检查（tsc --noEmit）
npm run build      # 类型检查 + 生产构建，输出 dist/
npm run preview    # 预览 dist 构建产物 http://localhost:4173
```

构建产物 `dist/` 为纯静态文件，可直接部署到任意静态托管。

### 移动端适配说明

- 根容器 `overflow-x-hidden`，页面边距使用 `px-3 sm:px-6` 响应式断点，375px 起无横向滚动。
- 筛选栏在窄屏折叠为「筛选条件」按钮（含已选数量角标与重置），展开后为 2 列网格。
- 图表通过 `useIsMobile` 收紧 `grid` 边距、截断坐标轴标签（10–11px）、图例下置并开启 `type: 'scroll'`、
  `tooltip.confine: true` 防溢出，容器高度 `h-64 sm:h-80`，网格 `grid-cols-1 lg:grid-cols-2`。
- 表格在 `md` 以下切换为垂直卡片列表（书名、作者、平台 / 状态徽章、评分 / 在读 / 字数），点击同样可打开雷达详情。

---

## Vercel 一键部署

仓库已包含 `vercel.json`，无需任何手工配置：

- `framework: vite`、`installCommand: npm install`、`buildCommand: npm run build`、`outputDirectory: dist`
- `rewrites` 将所有路径重写到 `/index.html`，直接访问子路径或刷新页面不会 404
- `/assets/*` 设置 `Cache-Control: public, max-age=31536000, immutable`

**方式一：网页导入**

1. 将仓库推送到 GitHub / GitLab / Bitbucket。
2. 打开 [vercel.com/new](https://vercel.com/new)，选择该仓库并 Import。
3. 框架自动识别为 Vite，直接点击 **Deploy** 即可。
4. 部署完成后，用手机扫描控制台提供的二维码即可访问（工程内无任何 `localhost` 或绝对文件路径硬编码）。

**方式二：命令行**

```bash
npm i -g vercel
vercel          # 首次部署（按提示关联项目）
vercel --prod   # 发布到生产环境
```

> 若使用其他平台的子路径部署，请在 `vite.config.ts` 中补 `base` 字段；Vercel 根路径部署无需设置。

---

## 远程数据源与离线降级

### 环境变量（构建时注入）

复制 `.env.example` 为 `.env.local` 并按需填写：

| 变量 | 说明 |
| --- | --- |
| `VITE_REMOTE_NOVELS_URL` | 远程 `novels.json`（12 字段数组）；留空则完全离线使用内置数据 |
| `VITE_REMOTE_META_URL` | 可选，`dataset_meta.json`；未配置时自动按 `novels.json` 同目录推导，`snapshot_diff.json` 同样自动推导 |

推荐使用 jsDelivr 加速 GitHub 资源：

```text
https://cdn.jsdelivr.net/gh/<owner>/<repo>@main/data_pipeline/exported/novels.json
https://cdn.jsdelivr.net/gh/<owner>/<repo>@main/data_pipeline/exported/dataset_meta.json
https://cdn.jsdelivr.net/gh/<owner>/<repo>@main/data_pipeline/exported/snapshot_diff.json
```

### 页面热配置（无需重新构建）

页头齿轮按钮打开紧凑「远程源配置」浮层，可粘贴远程 URL 并「测试并应用 / 清空配置」；
配置保存在 `localStorage`（键名 `web_novel_remote_url`），优先级为：localStorage → 环境变量 → 内置数据。
页头徽章多态展示「远程数据（同步时间 + 刷新）/ 已降级（原因 + 重试）/ 内置演示数据 / 自定义文件（恢复默认）」。

### 自动降级策略

`src/services/novelService.ts` 复用 `fileImport.ts` 的强 Schema 与数值范围校验：

- 仅允许 `http://` / `https://` 地址；离线（`navigator.onLine === false`）立即降级，不等待超时；
- 超时（`AbortController`，默认 6000ms）、CORS、HTTP 非 2xx、HTML 错误页、非 JSON、空数组 → 整体降级到内置 90 条数据；
- 远程 `dataset_meta.json` / `snapshot_diff.json` 独立非阻塞拉取，缺失或失败仅隐藏对应模块；
- 降级不阻塞渲染，页头琥珀色徽章与暖黄色 Toast 会明确提示降级原因。

---

## 数据契约（16 字段）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | string | `platform + title + author` 的 FNV-1a 32bit → base36 短哈希，前缀 `nv_`；前端与 Python 算法一致 |
| `title` | string | 书名，去除《》与多余空白 |
| `author` | string | 作者笔名 |
| `platform` | string | 番茄小说 / 起点中文网 / 晋江文学城 / 七猫免费小说（可扩展） |
| `channel` | `男频` \| `女频` | 频道 |
| `category` | string | 玄幻 / 都市脑洞 / 末世科幻 / 悬疑灵异 / 无限流 / 古言 / 轻小说 / 历史架空 / 其他 |
| `tags` | string[] | 2–4 个标签 |
| `wordCount` | number | 万字，5–300，保留 1 位小数 |
| `status` | `连载中` \| `已完结` | 连载状态 |
| `rating` | number | 6.5–9.8，保留 1 位小数 |
| `readingCount` | number | 在读人数（综合热度），5,000–1,200,000 |
| `publishMonth` | string | `YYYY-MM` |
| `subscriptions` | number | 订阅人数，1,000–350,000 |
| `monthlyTickets` | number | 月票数，500–180,000 |
| `region` | string | 省级行政区规范全称（与 DataV `100000_full.json` 一致，如 `广东省`） |
| `bookUrl` | string | 作品外链（各平台官网检索 / 详情页），保证可直接打开 |

> 后 4 个字段为新增度量：远程或本地导入旧版 12 字段数据时，`src/utils/derive.ts`
> （Python 侧 `scraper/derive.py`）会按「热度 × 评分 × 题材 + 稳定哈希」的确定性规则自动补全，
> 区间越界自动收敛，旧数据永不报错。

---

## 前端 CSV / JSON 导入规范

入口：页头 **导入数据** 按钮（移动端为图标按钮），导入成功后替换当前数据集，并在 Toast 中显示
`导入成功 / 跳过条数`；失败明细精确到行号。

**模板**：点击 **下载模板** 可获得 `novels_template.csv`（含 3 条标准示例）。

**CSV 规范**

- 编码 UTF-8 / UTF-8 with BOM 均可，自动剥离 BOM；分隔符为逗号，支持 RFC 4180 双引号、引号内逗号 / 换行 / `""` 转义；兼容 CRLF 与 LF。
- 首行为表头，字段顺序不限；表头大小写、前后空白、下划线 / 连字符不敏感，也支持常见中文别名：

  | 契约字段 | 可用表头示例 |
  | --- | --- |
  | `title` | title / name / 书名 / 作品名 |
  | `author` | author / writer / 作者 |
  | `platform` | platform / 平台 / 来源 |
  | `channel` | channel / 频道 |
  | `category` | category / genre / 题材 / 分类 |
  | `tags` | tags / 标签 |
  | `wordCount` | wordCount / word_count / 字数 / 字数(万字) |
  | `status` | status / 状态 / 连载状态 |
  | `rating` | rating / score / 评分 / 得分 |
  | `readingCount` | readingCount / 在读人数 / 热度 / 阅读量 |
  | `publishMonth` | publishMonth / 上架时间 / 月份 |
  | `subscriptions` | subscriptions / 订阅人数 |
  | `monthlyTickets` | monthlyTickets / 月票数 |
  | `region` | region / province / 省份 / 所属地域 |
  | `bookUrl` | bookUrl / url / 链接 / 详情页 |

- `tags` 用竖线 `|` 拼接（也接受 `,` `，` `;` `；` `、`），最多取 4 个。
- 枚举支持别名（如 `连载` / `ongoing` → `连载中`，`男生` / `male` → `男频`，`仙侠` → `玄幻`）。
- `wordCount` / `rating` / `readingCount` 支持 `128.4`、`1,234,567`、`50万`；越界或非数字会被跳过并提示。
- 脏行（缺书名 / 作者 / 平台、枚举无法识别、月份非 `YYYY-MM`、ID 重复）逐行跳过，不会中断整体导入，最多展示 30 条错误明细。

**JSON 规范**：顶层为数组，或 `{ "novels": [...] }` / `{ "data": [...] }`；键名同样支持上表别名。
`id` 缺失时自动按稳定哈希生成，保证重复导入结果一致。

---

## 吸量效率与快照异动

### 吸量效率指数（Efficiency Index）

`src/utils/analytics.ts` 的 `computeEfficiencyIndex(novel)`：

```text
效率指数 = Math.round(readingCount / Math.max(wordCount, 1))   // 单位：人 / 万字
```

- 榜单表格可点击「吸量效率」列升 / 降序，单本弹窗展示 `X,XXX 人/万字` 及相对**同题材平均效率**的增幅百分比（高于均值用暖珊瑚红高亮）。
- **新书黑马**：`wordCount <= 60` 万字且效率指数位于同题材前 20% 时自动标记，并在表格与详情弹窗展示徽章。
- 五维雷达图将本书与同题材均值统一标准化到 0–100：口碑评分（全量归一化）、读者热度（`log10(readingCount)` 归一化，避免头部爆款压扁腰部）、字数体量、标签热门度（本书标签在全量中的平均出现频次）、同类排名（同题材内按 `评分 × log10(热度)` 的百分位）。

### 两期快照异动（Snapshot Diff）

`snapshot_diff.json` 由 Python 管道生成，字段契约见上文；前端 `SnapshotDiffPanel` 位于 KPI 卡片下方：

- `hasBaseline: false`（首次运行 / 无历史基线）或自定义文件导入模式时，面板优雅隐藏并提示「暂无历史对比基线」。
- 三个标签「新上榜 (N) / 热度飙升 (N) / 掉出榜单 (N)」严格联动全局筛选（平台 / 频道 / 题材 / 状态），计数随之变化。
- 飙升项展示暖珊瑚红 `↑` 与 `+XX.X%` / `↑N名` 徽章；点击新上榜 / 飙升条目直接打开单本五维雷达弹窗，点击掉榜条目提示该书当前不在在榜明细中。
- 差分口径：名次按 `readingCount` 降序；`newEntries` 为本期新出现，`surging` 为两期均在榜且正增长（按涨幅 / 增量降序取 TOP 15），`dropped` 为上期在榜但本期掉出（取 TOP 15）。

---

## AI 简报助手

页头 **AI 趋势简报** 按钮打开右侧抽屉。

**本地免 Key 模式（默认，开箱可用）**

- 点击「生成简报」即按当前筛选结果输出 4 段式结构化简报：整体概况、题材结构、平台与生命周期、机会与风险。
- 支持追问式问答，本地关键词意图识别覆盖：题材排行、蓝海/空白题材、平台对比、完结率、评分与字数关系、
  标签热度、月度趋势、头部作品等，答案全部基于当前数据集实时计算，不联网、不消耗额度。

**可选：接入 OpenAI 兼容 API**

1. 抽屉内展开「模型配置」。
2. 填写 `Base URL`（默认 `https://api.openai.com/v1`）、`Model`（默认 `gpt-4o-mini`）、`API Key`。
3. 保存后生成简报与问答将走 `/chat/completions` SSE 流式输出。

注意：

- Key 仅存放在浏览器 `sessionStorage`（键名 `novel-insight.ai-config`），关闭标签页即失效，不写入磁盘、不上传任何第三方服务。
- 接口异常 / 网络失败时自动回退到本地规则引擎，界面不会中断。
- 如需在浏览器直连，请确认对应网关允许 CORS；生产环境建议经由自有后端代理转发。

---

## Python 采集与清洗管道

详细设计、字段别名表与合规细节见 [scraper/README.md](scraper/README.md)。

### 安装

```bash
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

pip install -r scraper/requirements.txt
```

依赖：`httpx`、`beautifulsoup4`、`lxml`、`pydantic>=2.0`、`pytest`。

### 命令示例（均在项目根目录执行）

```bash
# 0) 查看全部已注册数据源（适配器注册中心自动发现）
python -m scraper.main list-sources

# 1) 离线 HTML 快照 → raw → processed → exported 全链路，并同步前端内置数据
python -m scraper.main run --source local_html --input scraper/fixtures/sample_ranking.html --sync-frontend

# 2) 第三方 CSV 批量清洗（缺失平台名时用 --default-platform 兜底）
python -m scraper.main run --source third_party_csv --input scraper/fixtures/sample_third_party.csv --default-platform 起点中文网 --sync-frontend

# 3) 浏览器控制台人工导出 CSV（tools/ranking-console.js 产物，平台名可从文件名推断）
python -m scraper.main run --source console_export --input scraper/fixtures/novels_番茄小说_2026-12-15.csv

# 4) 在线公开榜单合规采集（先校验 robots.txt，单线程 + 2.5–5.0s 随机间隔）
python -m scraper.main run --source public_ranking --url https://example.com/ranking --platform 起点中文网 --pages 2 --limit 120

# 5) 复用 raw 快照离线重跑（多源合并 + 重新生成差分）
python -m scraper.main process --raw-dirs data_pipeline/raw/local_html/20261214_080000

# 6) 仅从 processed 层重新导出
python -m scraper.main export --sync-frontend

# 7) 独立质量门禁（CI 同款，含 exported 与 src/data 一致性校验）
python -m scraper.validate_export --dir data_pipeline/exported --min-records 20
```

默认输出到 `data_pipeline/exported/`；加 `--sync-frontend` 会原子同步 `novels.json` /
`dataset_meta.json` / `snapshot_diff.json` 到 `src/data/`，供前端内置兜底。

其他常用参数：`--column-map mapping.json`（自定义表头映射）、`--pages 2`（在线翻页，上限 3）、
`--min-delay` / `--max-delay`（覆盖默认限速）、`--min-records`（质量门禁下限，默认 10，
也支持 `MIN_EXPORT_RECORDS` 环境变量）、`--no-baseline`（首次调试时忽略 / 不轮转基线）、
`--pipeline-dir`（自定义三层存储根目录）、`--verbose`（采集日志）。

### 输出与分层

- `data_pipeline/raw/<source_id>/<YYYYMMDD_HHMMSS>/`：原始文件（`source.html` / `source.csv` / `page-N.html`）+ `manifest.json`（来源、时间、路径、SHA-256）
- `data_pipeline/processed/`：`merged_processed.jsonl`、`prev_processed.jsonl`（哈希比对后留存的历史基线）、`quality_report.json`
- `data_pipeline/exported/`：`novels.json`、`novels.csv`（UTF-8 BOM，`tags` 用 `|`）、`dataset_meta.json`、`snapshot_diff.json`
- 终端打印质量报告：原始条数、字段映射、通过 / 去重 / 丢弃统计、补全字段、题材与平台分布、异动摘要

`data_pipeline/raw` 与 `data_pipeline/processed` 已被 `.gitignore` 忽略（保留 `.gitkeep`），
仅 `exported/` 与 `src/data/` 进入版本库，避免仓库被原始快照撑大。

两份数据文件均可直接通过看板的 CSV / JSON 导入功能回灌，字段与前端契约完全一致。

### 合规底线

- 抓取前用标准库 `urllib.robotparser` 校验目标路径；禁止抓取的路径自动跳过并记录日志。
- 仅采集免登录公开榜单列表页的元数据，不抓取正文、VIP 章节、评论，不绕过登录 / 验证码 / 字体加密。
- 单线程串行，每次请求随机休眠 2.5–5.0 秒；5xx 指数退避最多重试 2 次；遇 403 / 429 立即熔断该站点并告警。
- 请遵守目标站点服务条款与当地法律法规，仅用于学习研究。

### 测试

```bash
python -m pytest scraper/tests -v
```

覆盖中文数值解析、标签多格式、月份 / 状态 / 频道归一、缺失字段补全、去重、编码回退、
表头模糊映射、robots 拒绝、HTML 解析、两期快照差分（新增 / 飙升 / 掉榜 / 名次）、
原始快照与基线轮转、质量门禁及端到端导出校验。

---

## GitHub Actions 每日同步

工作流文件：`.github/workflows/sync-data.yml`。

**触发方式**

- **定时**：每天 20:00 UTC（北京时间次日 04:00，cron `0 20 * * *`），默认读取仓库内数据集 `datasets/novel_ranking.csv`。
- **手动**：Actions → **Sync Web Novel Dataset** → **Run workflow**，可选参数：
  - `source`：`third_party_csv`（默认，读仓库数据集）/ `local_html` / `public_ranking`（需先配 Secret）
  - `limit`：在线采集最多条数（默认 `100`）
  - `skip_ci`：提交信息追加 `[skip ci]`（默认 `true`，节省 Vercel 构建额度）

**数据源：仓库内 CSV 数据集**

公开榜单站点普遍存在 `probe.js` 反爬、JS 渲染、字体加密或字段残缺（缺字数或热度），无法在合规前提下满足 12 字段契约，因此定时任务改用**仓库内 CSV**作为数据源：

- 文件：`datasets/novel_ranking.csv`，UTF-8 BOM，表头即契约字段：
  `id,title,author,platform,channel,category,tags,wordCount,status,rating,readingCount,publishMonth`
- 更新数据：替换该 CSV（表头可用中文，管道会按 `COLUMN_ALIASES` 自动映射，也可在 CLI 用 `--column-map` 覆盖）→ 提交后次日的定时任务即产出新的 `snapshot_diff.json`。
- 校验：少于 20 条有效记录会被质量门禁拦下。

**真实榜单数据（晋江文学城）**

`datasets/novel_ranking_jjwxc.csv` 由 [`tools/jjwxc-export.mjs`](tools/jjwxc-export.mjs) 从晋江月度排行榜实时导出（200 条），字段真实性：

| 字段 | 来源 |
| --- | --- |
| `title` / `author` / `status` / `wordCount` / `publishMonth` | 榜单页直出，真实 |
| `category` / `tags` | 由「类型」列（如 `原创-言情-架空历史-仙侠`）映射 |
| `readingCount` | 由「作品积分」除以动态系数换算（≤1,200,000），非真实在读人数 |
| `rating` | 榜单无评分，清洗时按 `DEFAULT_RATING` 补全 |

定时任务会把这份数据集与 `datasets/novel_ranking.csv` **合并**后跑管道；晋江作品普遍在 5–20 万字，因此契约字数下限已从 20 万放宽到 **5 万**（前端导入校验同步放宽）。

**真实榜单数据（起点中文网）**

`datasets/novel_ranking_qidian.csv` 由 [`tools/qidian-export.mjs`](tools/qidian-export.mjs) 从起点公开榜单实时导出：月票榜 25 页 + 畅销榜 10 页共 699 条榜单条目，去重后逐本读取作品详情页，最终产出 208 条有效作品（字数越界 / 缺月票的条目会被脚本剔除）。起点对脚本 UA 的直连请求返回 HTTP 202 验证页，因此脚本用无头 Edge 落地 Cookie 后在页面内同源 `fetch` 解析，不抓正文、不解析字体加密。

| 字段 | 来源 |
| --- | --- |
| `title` / `author` / `status` / `category` / `wordCount` / `publishMonth` | 榜单页与详情页直出，真实（字数取「75.12万字」，上架月份取首章「首发时间」） |
| `tags` | 主分类 + 子分类（如 `玄幻|东方玄幻`） |
| `monthlyTickets` | 详情页「本月票数」，真实 |
| `bookUrl` | 作品详情页 `https://www.qidian.com/book/{bid}/`，可直接打开 |
| `readingCount` | 由「总推荐」按最大总量等比压缩（≤ 1,200,000），非真实在读人数 |
| `subscriptions` / `region` / `rating` | 平台未公开，清洗层按 `derive.py` 确定性规则补全 |

合并这三份 CSV 后起点中文网以 230 条成为作品数最多的平台（晋江 168 / 番茄 29 / 七猫 19，合计 446 条）：

**手动兜底：浏览器控制台导出（`console_export`）**

如果某个榜单页需要人工登录态才能查看，可在浏览器控制台运行 [`tools/ranking-console.js`](tools/ranking-console.js)，导出 `novels_<平台>_<日期>.csv`，再执行：

```bash
python -m scraper.main run --source console_export --input novels_番茄小说_2026-12-15.csv
```

平台名可由文件名推断，也可用 `--default-platform` 指定。注意脚本对缺失字段会按排名估算（字数 / 热度 / 评分 / 上架月份），这类数据只适合趋势观察，不建议作为正式榜单基线。

**权限与并发**：`permissions: contents: write`；`concurrency: { group: sync-novel-data, cancel-in-progress: false }`，避免多次运行互相覆盖。

**执行链路**

1. 备份 `src/data/novels.json`、`dataset_meta.json`、`snapshot_diff.json` 到 `/tmp/backup_data/`。
2. **播种上期基线**：`processed/` 不入库，因此用仓库中已提交的 `src/data/novels.json` 重建 `prev_processed.jsonl`，否则差分引擎每次都是冷启动、永远产不出异动。
3. 运行 `scraper` 管道（`pytest` → 采集/读取 → 三层存储 → 两期差分 → 导出 → 同步 `src/data/`）。
4. `python -m scraper.validate_export` 质量门禁，不通过即回滚并终止，绝不提交空数据或脏数据。
5. **实质 Diff 检测**：只比较 `src/data/novels.json`、`data_pipeline/exported/novels.json`、`data_pipeline/exported/novels.csv`、`src/data/snapshot_diff.json`（JSON 忽略 `generatedAt` / `currentAt` / `baselineAt`）；仅时间戳变动时回滚并跳过提交。
6. 有实质变化时由 `github-actions[bot]` 仅提交 `data_pipeline/exported/*` 与 `src/data/*`（`raw/`、`processed/` 永不入库），`git pull --rebase` 后推送；Commit 形如
   `chore(data): sync web novel dataset (2026-12-14, 90 records)`，`skip_ci=true` 时追加 ` [skip ci]`。
7. 向 `$GITHUB_STEP_SUMMARY` 写入 Markdown 摘要表（日期、数据源、有效条数、新上榜 / 飙升 / 掉榜、是否提交、Commit SHA、运行状态）。

**开启权限与手动演练**

1. 仓库 **Settings → Actions → General → Workflow permissions** 选择 **Read and write permissions** 并保存。
2. 手动演练：**Actions → Sync Web Novel Dataset → Run workflow**，`source=third_party_csv` 直接运行；首次运行会把演示快照替换为基于仓库数据集的真实差分结果。
3. 仅当想切回在线采集时，才需要 **Settings → Secrets and variables → Actions** 配置 `NOVEL_RANKING_URL`（免登录公开榜单页，且 robots.txt 允许）与可选的 `NOVEL_PLATFORM`；未配置时该 `source` 会直接报错退出。

> 提交后的数据可直接通过 GitHub Raw / jsDelivr 被前端远程拉取，实现零服务器成本的准实时看板。

---

## 验收自检清单

| 项 | 命令 | 期望 |
| --- | --- | --- |
| 类型检查 | `npm run typecheck` | 0 error |
| 生产构建 | `npm run build` | 0 error / 0 warning，产出 `dist/` |
| 部署配置 | `cat vercel.json` | SPA `rewrites` 指向 `/index.html` |
| 管道测试 | `python -m pytest scraper/tests -v` | 全部通过 |
| 导出质量门禁 | `python -m scraper.validate_export --dir data_pipeline/exported --min-records 80` | 通过 |
| 分层管道 | `python -m scraper.main run --source local_html --input scraper/fixtures/sample_ranking.html` | 生成 raw / processed / exported 三层产物 |
| 两期差分 | 连续运行两次管道 | 第二次 `snapshot_diff.hasBaseline = true` |
| 数据契约 | `python -m scraper.main run --source third_party_csv --input scraper/fixtures/sample_third_party.csv` | 输出 12 字段 JSON / CSV 并打印质量报告 |
