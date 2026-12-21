# 电影评分平均分 TOP 10 数据可视化大屏

面向电影口碑 / 市场研究的单页数据大屏：React 18 + TypeScript + Vite + Tailwind CSS + 原生 ECharts，
配套 `scraper/` Python 电影数据清洗与导出管道，前后端共享同一套 17 字段数据契约。

## 核心能力

- **点题模块**：`电影评分平均分 TOP 10` 评分榜（综合评分降序、同分按评价人数优先，随全局筛选实时联动，点击卡片查看单片详情）。
- **KPI 与交互图表**：收录影片数 / 当前度量总量 / 平均评分 / 头部类型；类型排行下钻、片长 × 评分气泡、上映趋势双轴、
  标签矩形树、平台结构堆叠柱、制片国家/地区热力排行 TOP 12（点击柱条联动筛选）。
- **榜单异动追踪**：两期快照差分（新上榜 / 热度飙升 / 掉出榜单 / 留存），分级连续序号徽章与全库总榜标签。
- **单片 / 多片分析**：五维雷达详情弹窗、最多 4 部影片同屏对比、热度密度（每百分钟评价人数）与新锐黑马标记。
- **数据加载**：`public/data/movies.json` 异步加载，`?t=${Date.now()}` 与 `cache: 'no-store'` 防缓存；远程失败自动降级到内置样本。
- **导入导出**：页头仅保留「导入数据」（`<label>` 兼容手机与微信内置浏览器上传）与「AI 趋势简报」；支持导出 PNG、导出 Markdown 分析报告。
- **AI 简报**：多协议接口配置 + 12 个服务商预设 + 延迟测速 + 连通性测试，本地智能规则引擎免 Key 兜底。
- **视觉与移动端**：浅色极简风格（深石板蓝 `#0f172a` + 暖珊瑚红 `#ef4444`），全局 `no-referrer` 防盗链与 3:4 竖版无裂图海报兜底；375–430px 竖屏深度适配。
- **时间口径**：全站统一北京时间（UTC+8）格式化。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 框架 | React 18 + TypeScript（strict） |
| 构建 | Vite 5 + Rollup 手动分包 |
| 样式 | Tailwind CSS 3.4 |
| 图表 | 原生 `echarts` 5（自封装 `EChart`） |
| 图标 | lucide-react |
| 数据管道 | Python 3.10+ / pydantic v2 / pytest |

## 目录结构

```
.
├── public/data/                 # 运行时异步加载：movies.json / fallback_movies.json / dataset_meta.json / snapshot_diff.json
├── src/
│   ├── App.tsx                  # 页面装配、筛选联动、数据源切换
│   ├── types/movie.ts           # 电影统一数据契约（Movie / MetricKey / SnapshotDiff / AI 配置）
│   ├── data/                    # 构建期兜底四件套（与 public/data 同步）
│   ├── services/
│   │   ├── movieService.ts      # 异步拉取、防缓存、Schema 校验、超时熔断、自动降级
│   │   └── aiProvider.ts        # 多协议 AI 配置、12 服务商预设、延迟测速与连通性测试
│   ├── utils/                   # analytics / derive / fileImport / aiAnalyst / platformTheme
│   └── components/
│       ├── common/              # EChart、ChartCard、PosterCover（3:4 海报兜底）、骨架屏、Toast
│       ├── layout/              # Header、FilterBar、SharePopover
│       ├── dashboard/           # KpiCards、TopRatingBoard、SnapshotDiffPanel、详情 / 对比弹窗、AI 简报抽屉
│       ├── charts/              # 类型排行、制片国家排行、上映趋势、标签矩形树、平台结构、片长评分气泡、占比饼图
│       └── table/               # 桌面表格 + 移动端卡片双视图
├── scraper/                     # Python 电影数据清洗与导出管道
│   ├── seed_movies.py           # 电影种子数据生成（292 部）
│   ├── models.py / cleaner.py / derive.py / diff_engine.py / exporter.py / validate_export.py / pipeline.py
│   └── tests/                   # pytest 契约与管道测试
└── data_pipeline/exported/      # movies.json / movies.csv / dataset_meta.json / snapshot_diff.json
```

## 本地开发

```bash
npm install
npm run dev        # http://localhost:5173
npm run typecheck  # tsc --noEmit
npm run build      # 类型检查 + 生产构建 -> dist/
npm run preview    # http://localhost:4173
```

## 数据契约（`src/types/movie.ts`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | `platform + title + director` 的 FNV-1a 32bit → base36，前缀 `mv_` |
| `title` | string | 电影名称 |
| `director` | string | 导演 |
| `platform` | string | 豆瓣电影 / 猫眼电影 / 淘票票 / IMDb / TMDb |
| `regionGroup` | `华语` \| `欧美` \| `日韩` \| `其他地区` | 制片大区 |
| `category` | string | 剧情 / 科幻 / 动作 / 动画 / 喜剧 / 悬疑 / 犯罪 / 爱情 / 奇幻 / 战争 / 其他 |
| `tags` | string[] | 2–4 个风格 / 流派标签，严格去重并过滤「热门 / 推荐 / 高分 / 未知 / 缺少」等噪音词 |
| `duration` | number | 片长（分钟） |
| `status` | `经典佳作` \| `院线热映` | 上映状态 |
| `rating` | number | 综合评分 0.0–10.0，保留 1 位小数 |
| `reviewCount` | number | 评价人数，保留真实梯度，不设低天花板削平 |
| `releaseMonth` | string | 上映年月 `YYYY-MM`，支持时间段筛选 |
| `releaseYear` | number | 上映年份（如 `1994`） |
| `wishCount` | number | 想看 / 收藏人数 |
| `boxOffice` | number | 票房 / 热度指数（万元） |
| `country` | string | 制片国家 / 地区规范中文名 |
| `movieUrl?` | string | 外部跳转链接；导出时省略默认值，由前端按平台 + 片名动态拼接 |
| `posterUrl?` | string | 真实电影海报链接；缺失或加载失败由 `<PosterCover />` 3:4 排版海报兜底 |

选填字段 `wishCount / boxOffice / country / movieUrl / posterUrl` 缺失时，`src/utils/derive.ts` 与
`scraper/derive.py` 按相同确定性规则补全，旧数据导入永不报错。

## 指标口径

- **KPI / 图表度量切换**：评价人数（人） / 想看人数（人） / 票房指数（万元）。
- **评分平均分 TOP 10**：按 `rating` 降序，同分按 `reviewCount` 降序，名次随全局筛选作用域实时重算。
- **热度密度**：`Math.round(reviewCount / Math.max(duration, 1) * 100)`，单位「人 / 百分钟」；2020 年后上映且位于同类型前 20% 标记「新锐黑马」。
- **上映趋势**：筛选区间超过 36 个月时自动按年份聚合，避免横轴出现数百个月份。
- **时段预设**：全部 / 近 1 年 / 近 3 年 / 近 5 年（锚点取数据集最新上映月份）。

## 前端数据导入

页头「导入数据」按钮（`<label>` 实现，兼容手机与微信内置浏览器）支持 CSV / JSON：
表头字段顺序不限，支持中文别名（片名 / 导演 / 平台 / 制片大区 / 类型 / 标签 / 片长 / 评分 / 评价人数 / 上映年月 / 想看人数 / 票房 / 国家地区 / 海报链接等）；
`tags` 可用 `|` `,` `、` 等分隔；脏行逐行跳过并提示原因。

## Python 数据管道

```bash
# 生成 292 部电影种子数据集（同步 public/data、src/data、data_pipeline/exported）
.venv/Scripts/python.exe scraper/seed_movies.py

# 清洗 + 差分 + 导出 + 同步前端 + 质量门禁
.venv/Scripts/python.exe -m scraper.main run

# 仅执行导出质量门禁
.venv/Scripts/python.exe -m scraper.main validate

# 测试
.venv/Scripts/python.exe -m pytest scraper/tests -q
```

数据为公开榜单口径的整理样本，评分 / 评价人数 / 票房为近似值，仅用于可视化学习研究。

## 部署

`npm run build` 生成的 `dist/` 为纯静态文件，可直接部署到任意静态托管；`vercel.json` 已包含 SPA 重写与静态资源缓存配置。
