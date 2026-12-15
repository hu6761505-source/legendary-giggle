# 网络小说数据采集与清洗管道（`scraper/`）

与前端看板共享同一套 16 字段数据契约，输出可直接被看板导入的 `novels.json` / `novels.csv`。

## 架构：插件式适配器注册中心 + 三层存储

```
scraper/
├── requirements.txt          # httpx / beautifulsoup4 / lxml / pydantic / pytest
├── config.py                 # 三层路径、限速与合规参数、题材映射、COLUMN_ALIASES、门禁阈值
├── compliance.py             # robots.txt 校验器 + 随机抖动限速器
├── models.py                 # RawNovelDraft / RawArtifact / NovelRecord / DatasetMeta / SnapshotDiff
├── storage.py                # LayeredStorage：raw → processed → exported，哈希比对基线轮转
├── adapters/
│   ├── base.py               # BaseSourceAdapter：fetch_raw() + parse_raw() 统一契约
│   ├── registry.py           # @register_adapter("source_id") 注册中心（自动发现 + 别名）
│   ├── public_ranking.py     # 在线公开榜单：robots + 限速 + 熔断 + 选择器配置
│   ├── local_html.py         # 离线 HTML 快照解析（结构与选择器调试）
│   ├── third_party_csv.py    # Kaggle / 天池等 CSV：编码回退 + 表头模糊映射
│   └── console_export.py     # 浏览器控制台人工导出 CSV：平台名可从文件名推断
├── fixtures/
│   ├── sample_ranking.html   # 脱敏榜单快照（含脏数据行）
│   ├── sample_third_party.csv# 混合中英文表头 / 脏数值 / 列表格式标签
│   └── novels_番茄小说_2026-12-15.csv  # 控制台导出样本（BOM + 竖线标签）
├── cleaner.py                # 中文数值 / 枚举 / 标签 / 题材 / 月份清洗与补全
├── diff_engine.py            # 两期快照差分：新增 / 飙升 / 掉榜 / 名次变化
├── pipeline.py               # 管道编排：raw → 离线解析 → 清洗 → 基线 → 差分 → 导出 → 门禁
├── exporter.py               # 原子导出 JSON / UTF-8-SIG CSV / 元信息 / 异动快照
├── validate_export.py        # 独立质量门禁 CLI（CI 同款）
├── main.py                   # CLI 入口（list-sources / run / process / export）
└── tests/
    ├── test_cleaner.py
    ├── test_csv_adapter.py
    ├── test_console_export.py
    ├── test_diff_engine.py
    └── test_pipeline.py
```

### 统一适配器契约

所有数据源都继承 `adapters.base.BaseSourceAdapter`，并通过装饰器自动注册：

```python
@register_adapter("my_source", "来源说明", aliases=("my",))
class MySourceAdapter(BaseSourceAdapter):
    def fetch_raw(self, storage, **kwargs) -> RawArtifact:
        """只下载 / 拷贝原始文件到 raw 层，不做字段清洗。"""

    def parse_raw(self, artifact) -> list[RawNovelDraft]:
        """只读 raw 快照离线解析，严禁发起任何网络请求。"""
```

新增平台只需新增一个适配器文件并在 `adapters/__init__.py` 中导入，`main.py` / `pipeline.py`
不含任何 `if source == ...` 分支。

## 安装

```bash
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

pip install -r scraper/requirements.txt
```

> 需要 Python 3.10+；`httpx` 仅在在线采集时才会被导入，离线场景不影响运行。

## CLI 子命令（项目根目录执行）

```bash
# 0) 查看全部已注册数据源
python -m scraper.main list-sources

# 1) 离线 HTML 快照 → raw → processed → exported 全链路，并同步前端内置数据
python -m scraper.main run --source local_html --input scraper/fixtures/sample_ranking.html --sync-frontend

# 2) 第三方 CSV 批量清洗（缺失平台名时用 --default-platform 兜底）
python -m scraper.main run --source third_party_csv --input scraper/fixtures/sample_third_party.csv --default-platform 起点中文网 --sync-frontend

# 3) 浏览器控制台人工导出的 CSV（配合 tools/ranking-console.js，平台名可从文件名推断）
python -m scraper.main run --source console_export --input scraper/fixtures/novels_番茄小说_2026-12-15.csv

# 4) 在线公开榜单合规采集（先校验 robots.txt，单线程 + 2.5–5.0s 随机间隔）
python -m scraper.main run --source public_ranking --url https://example.com/ranking --platform 起点中文网 --pages 2 --limit 120

# 5) 复用已有 raw 快照离线重跑（多源合并 + 重新生成差分）
python -m scraper.main process --raw-dirs data_pipeline/raw/local_html/20261214_080000 data_pipeline/raw/third_party_csv/20261214_080000

# 6) 仅从 processed 层重新导出（可选同步前端）
python -m scraper.main export --sync-frontend

# 7) 独立质量门禁
python -m scraper.validate_export --dir data_pipeline/exported --min-records 20
```

### 常用参数

| 参数 | 说明 |
| --- | --- |
| `--source` | `run` 必填，source_id 或别名（见 `list-sources`） |
| `--input` | 输入文件，可重复传入（多份 CSV 合并为一个数据源） |
| `--output-dir` | 导出目录，默认 `data_pipeline/exported` |
| `--pipeline-dir` | 三层存储根目录，默认 `data_pipeline/` |
| `--default-platform` | CSV 缺失平台时的兜底平台名 |
| `--column-map` | 自定义表头映射 JSON，如 `{"书籍名称": "title"}` 或 `{"title": ["book"]}` |
| `--url` / `--platform` / `--pages` | 在线模式的榜单地址、平台名、翻页数（上限 3） |
| `--limit` | 最多处理条数，默认 100 |
| `--min-delay` / `--max-delay` | 覆盖默认随机限速（2.5–5.0s） |
| `--min-records` | 质量门禁：有效记录数下限（默认 `MIN_EXPORT_RECORDS`，即 10） |
| `--raw-dirs` | `process` 必填，raw 快照目录（可传多个） |
| `--no-baseline` | 忽略历史基线且不轮转基线（首次调试） |
| `--no-validate` | 跳过导出后的质量门禁校验 |
| `--sync-frontend` | 原子同步 `novels.json` / `dataset_meta.json` / `snapshot_diff.json` 到 `src/data/` |
| `--verbose` | 输出采集日志 |

> 默认写入 `data_pipeline/exported/`，不会覆盖看板内置数据；只有显式加 `--sync-frontend` 才会同步到 `src/data/`。

## 合规边界

- **robots.txt 强制校验**：请求前由 `RobotsGuard`（标准库 `urllib.robotparser`）检查目标路径，
  命中 `Disallow` 自动跳过并记录日志；robots 获取失败采取保守拒绝。
- **仅公开元数据**：只采集免登录榜单列表页的书名、作者、题材、标签、字数、评分等字段；
  不抓取正文 / VIP 章节 / 评论，不绕过登录、验证码、字体加密。
- **温和限速**：单线程串行，每次请求随机休眠 `2.5–5.0` 秒（`REQUEST_DELAY_MIN/MAX`）。
- **退避与熔断**：5xx 指数退避最多重试 2 次（`MAX_RETRIES=2`，基数 1.5）；
  遇 `403 / 429` 立即熔断该站点并输出告警。
- 请遵守目标站点服务条款与当地法律法规，仅用于学习研究。

## 数据契约（16 字段）

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `id` | string | 由 `platform + title + author` 生成 FNV-1a 32bit → base36 短哈希（`nv_` 前缀），前端/Python 算法一致 |
| `title` | string | 去除《》与多余空白 |
| `author` | string | 非空 |
| `platform` | string | 番茄小说 / 起点中文网 / 晋江文学城 / 七猫免费小说（可扩展） |
| `channel` | `男频` \| `女频` | 缺失时按题材推断（古言→女频，玄幻 / 历史架空 / 末世科幻 / 无限流→男频） |
| `category` | string | 9 类：玄幻 / 都市脑洞 / 末世科幻 / 悬疑灵异 / 无限流 / 古言 / 轻小说 / 历史架空 / 其他 |
| `tags` | string[] | 去重去空，2–4 个 |
| `wordCount` | number | 万字，5.0–300.0，保留 1 位小数 |
| `status` | `连载中` \| `已完结` | 支持 连载 / 完结 / ongoing / finished 等别名 |
| `rating` | number | 6.5–9.8，保留 1 位小数（5 分制自动 ×2） |
| `readingCount` | number | 5,000–1,200,000 |
| `publishMonth` | string | `YYYY-MM`，支持 `2026/1`、`2026年3月`、`202601` |
| `subscriptions` | number | 订阅人数，1,000–350,000；缺失按 `derive.estimate_subscriptions` 推导（与前端一致） |
| `monthlyTickets` | number | 月票数，500–180,000；缺失按 `derive.estimate_monthly_tickets` 推导（题材越高票越多） |
| `region` | string | 省级行政区规范全称（`derive.PROVINCES`，与 DataV GeoJSON 一致）；缺失按稳定哈希 + 产业权重分配 |
| `bookUrl` | string | 平台官网检索 / 详情页链接，缺省按平台规则生成，保证可直接打开 |

CSV 使用 `utf-8-sig`（带 BOM），`tags` 以竖线 `|` 拼接，`\r\n` 换行。

## 第三方 CSV 自动映射

`config.COLUMN_ALIASES` 定义列名别名，匹配时忽略大小写、前后空白、下划线与连字符：

| 契约字段 | 常见列名 |
| --- | --- |
| `title` | title / book_name / novel_name / name / 书名 / 作品名称 / 小说名 |
| `author` | author / writer / 作者 / 笔名 |
| `platform` | platform / source / 平台 / 来源 |
| `channel` | channel / audience / 频道 / 受众 |
| `category` | category / type / genre / 题材 / 分类 / 类型 / 主类别 |
| `tags` | tags / tag / keywords / 标签 / 关键词 |
| `wordCount` | wordCount / word_count / words / 字数 / 总字数 |
| `status` | status / 连载状态 / 是否完结 |
| `rating` | rating / score / 评分 / 豆瓣评分 / 读者评分 |
| `readingCount` | readingCount / clicks / views / reads / popularity / 在读人数 / 热度 / 点击量 / 人气 / 收藏数 |
| `publishMonth` | publish_month / date / 上架时间 / 发布时间 |

超出内置别名的私有表头，用 `--column-map` 覆盖：

```bash
python -m scraper.main run --source third_party_csv --input my.csv --column-map my_map.json
```

```json
{ "书籍名称": "title", "作者笔名": "author", "人气值": "readingCount" }
```

## 浏览器控制台人工导出（`console_export`）

当目标榜单页存在**字体加密 / 动态渲染 / 反爬挑战**，服务端无法在「仅采公开元数据、不绕过加密」
的合规前提下直采时，走人工导出兜底：

1. 在榜单页打开开发者工具控制台，粘贴并运行 [`tools/ranking-console.js`](../tools/ranking-console.js)，
   脚本按当前域名匹配番茄 / 起点 / 晋江 / 七猫预设，自动下载 `novels_<平台>_<日期>.csv`（UTF-8 BOM）。
2. 把文件交给管道：`python -m scraper.main run --source console_export --input <csv路径>`。

适配器行为：

- 原始 CSV 原样落盘到 `data_pipeline/raw/console_export/<timestamp>/` 并记录 SHA-256，可 `process --raw-dirs` 重跑；
- 平台名优先级：`platform` 列 → `--default-platform` → 文件名 `novels_<平台>_<日期>.csv`；
- 表头兼容契约字段与第三方别名，私有列仍可用 `--column-map` 覆盖。

> **数据真实性提示**：脚本对页面缺失的字段会按排名估算（字数缺失填 `50.0` 万、热度按
> `350000 × 0.92^名次` 合成、评分按名次线性衰减、上架月份回退当月）。适配器不会修正这些值，
> 因此人工导出数据只适合趋势观察；涉及吸量效率、两期差分等指标时请优先使用含真实字数的来源
> （如 `third_party_csv` 的公开数据集），或在导出前把估算行剔除。

自动化替代：`node tools/jjwxc-export.mjs` 会用无头 Edge 打开晋江月度排行榜，复用同一套字段规则
（真实书名 / 作者 / 字数 / 进度 / 发表时间，作品积分换算热度）直接产出 `datasets/novel_ranking_jjwxc.csv`，
产出可直接交给 `console_export` 或 `third_party_csv` 两种源消费。

起点同理：`node tools/qidian-export.mjs` 会用无头 Edge 打开起点月票榜（25 页）与畅销榜（10 页），
逐本读取作品详情页的「字数 / 总推荐 / 本月票数 / 首章首发时间」，产出 `datasets/novel_ranking_qidian.csv`；
月票数、作品链接、上架月份均为真实值，订阅人数与地域由 `derive.py` 补全。

### 编码与字段补全策略

- **编码回退**：依次尝试 `utf-8-sig` → `utf-8` → `gb18030` → `gbk`，终端打印实际命中的编码。
- **缺失 `channel`**：按标准化后的 `category` 推断（古言→女频；玄幻 / 历史架空 / 末世科幻 / 无限流→男频），其余回退 `DEFAULT_CHANNEL`。
- **缺失 `rating`**：按 `DEFAULT_RATING = 7.8` 平滑补全，并在质量报告中计入 `rating × N`。
- **缺失 `publishMonth`**：回退当前月份，同样在报告中注明。
- **缺失 `platform`**：沿用 `--default-platform`，未提供时回退 `第三方数据集`。
- 非空但非法的值（如 `2026-13`）不会被静默补全，整行计入校验失败并给出原因。

## 清洗规则

- **中文数值**：`"128.4万字"`、`"850000字"`、`"50万+"`、`"1.2亿人气"`、`"1,234,567"` 均可解析；`"暂无数据"` / `"无"` / `"-"` / `n/a` 视为缺失；负数与 0 直接丢弃。
- **字数归一**：无单位且大于 300 的数值按「字」换算为万字。
- **评分归一**：≤ 5.2 视为 5 分制自动 ×2，保留 1 位小数。
- **标签**：兼容 `|` `,` `，` `;` `；` `/` `、` 空格分隔，以及 Python 列表字符串 `"['玄幻', '系统']"`。
- **去重**：按 `(platform, title, author)` 三元组去重，保留首条。
- **容错**：单条脏数据仅跳过并记录原因（行号 + 原因），不中断整条管道；
  统计写入 `data_pipeline/processed/quality_report.json`。

## 三层存储与两期差分

| 层 | 路径 | 内容 |
| --- | --- | --- |
| raw | `data_pipeline/raw/<source_id>/<YYYYMMDD_HHMMSS>/` | 原始文件（`source.html` / `source.csv` / `page-N.html`）+ `manifest.json`（来源 / 时间 / 路径 / SHA-256 / 构造参数） |
| processed | `data_pipeline/processed/` | `merged_processed.jsonl`、`prev_processed.jsonl`、`quality_report.json` |
| exported | `data_pipeline/exported/` | `novels.json`、`novels.csv`、`dataset_meta.json`、`snapshot_diff.json` |

**历史基线留存**：覆盖 `merged_processed.jsonl` 前先比对内容哈希。首次写入或内容确实变化时，
把本期快照固化为 `prev_processed.jsonl`（下一期差分的基线）；若内容完全一致（重复跑同一份数据），
保留既有基线不被覆盖。

差分规则（`diff_engine.build_snapshot_diff`，对比 `prev_processed.jsonl` 与最新 merged）：

- 名次按 `readingCount` 降序计算；
- `newEntries`：本期新出现，`previousReadingCount = 0`、`deltaPercent = 100`；
- `surging`：两期均在榜且正增长，按涨跌幅 / 增量降序取 TOP 15；
- `dropped`：上期在榜、本期掉出，按上期热度取 TOP 15，`currentRank = null`；
- `rankDelta = previousRank - currentRank`，正数表示排名上升；
- **冷启动兜底**：无 `prev_processed.jsonl` 时返回 `hasBaseline = false` 的合法空结构，不报错。

## 质量门禁

`validate_export.py` 独立校验（CI 与 `main.py` 共用）：

- 16 字段齐全、无多余字段、ID 唯一；数值范围、`tags` 2–4 且去重、`publishMonth` 格式、枚举合法；
- `dataset_meta.totalRecords` 与 `sources` 计数和均等于实际记录数；
- `snapshot_diff` 的 summary 计数、`deltaReadingCount`、`deltaPercent`、`rankDelta` 与列表自洽；
- CSV 带 UTF-8 BOM、表头与行数一致、`tags` 以 `|` 分隔；
- `data_pipeline/exported/novels.json` 与 `src/data/novels.json` **字节一致**（`--no-frontend` 可跳过）。

最低记录数默认 10 条，可用 `--min-records` 或 `MIN_EXPORT_RECORDS` 环境变量覆盖：

```bash
python -m scraper.validate_export --dir data_pipeline/exported --min-records 20
MIN_EXPORT_RECORDS=50 python -m scraper.main export
```

不通过时以非零状态码退出，可直接用于 CI 卡点。

## 输出与质量报告

导出后终端打印：

- 原始记录数、字段映射对照（`源列 → 契约字段`）
- 通过校验数、去重剔除数、校验失败数
- 补全字段计数、丢弃原因统计
- 平均评分 / 平均字数 / 平均热度、题材与平台分布
- 新增 / 飙升 / 掉榜 / 留存摘要
- `novels.json` / `novels.csv` / `dataset_meta.json` / `snapshot_diff.json` 与质量报告路径

## 测试

```bash
python -m pytest scraper/tests -v
```

覆盖：数值 / 月份 / 状态 / 频道解析、题材映射、标签归一、5 分制换算、缺失字段补全与报告计数、
脏数据跳过、去重、ID 跨语言一致性、CSV 多编码回退与表头映射（含 `--column-map` 两种写法）、
适配器自动注册与别名、robots 拒绝、HTML 卡片解析、`fetch_raw`/`parse_raw` 离线契约、
raw 快照 manifest（路径 / SHA-256）、哈希基线轮转与重复运行保护、`process` / `export` 子命令、
两期快照差分、质量门禁与前端一致性、端到端导出。

## 输出自检

`exporter.verify_export()` 会在导出后回读 JSON，断言每行恰为 12 个契约字段、条目数一致；
`validate_export.validate_export_dir()` 进一步校验元信息、差分、CSV 与前端同步一致性，防止契约漂移。
所有导出均采用「临时文件 + `os.replace`」原子写入。
