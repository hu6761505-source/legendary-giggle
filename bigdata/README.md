# 大数据计算层：三源真实电影库（4,912 部） + GroupLens 千万级真实评分日志

全部数据来自公开真实来源，**不生成任何随机评分或虚构电影**。

## 一、三源真实数据融合

| 数据源 | 作用 | 真实规模 |
| --- | --- | --- |
| 现有 `scraper/` 多平台爬虫 | 头部中文电影保真：真实直连海报、中文维表、多平台 `rating / reviewCount`（不被覆盖） | 292 部精品核心（快照：`bigdata/data/curated_core_movies.json`） |
| GroupLens MovieLens `ml-32m.zip` | 全量真实用户评分日志（失败自动降级 `ml-25m` → `ml-10m`） | **32,000,204 条评分 · 200,948 位用户 · 84,432 部电影** |
| IMDb 官方公开非商业数据集 `datasets.imdbws.com` | 流式补齐 4,500+ 部真实电影的片名、年份、片长、类型、导演、评分、中文译名、制片地区与海报 | `title.basics / title.ratings / title.crew / name.basics / title.akas` 五表流式过滤 |

### 融合规则

- **评分换算**：MovieLens 原始 `0.5–5.0` 星 ×2 精确换算为 `1–10` 分；时间戳转为 UTC `YYYY-MM-DD`。
- **全量不截断**：`ratings.csv` 以 `zipfile + io.TextIOWrapper` 流式逐行遍历，不按前端维表提前 Inner Join；内存峰值 **132.9 MB**（< 300MB）。
- **均衡扩库**：从 `MovieLens ∩ IMDb` 真实电影（`movie / tvMovie`，真实 `runtimeMinutes` 40–360，IMDb `numVotes ≥ 10`）中：
  - 按真实热度（ML 评分人数 + IMDb 票数）与**年代 / 类型分层轮转配额**均衡选取 **4,300 部** `mrRatingCount ≥ 10` 的真实热门/经典电影；
  - 额外保留 **320 部** `mrRatingCount` 在 `1–9` 的真实冷门高分/普通电影（高均分 + 普通冷门混合），用于前端演示 `不过滤` 与 `>= 10` 的真实过滤效果；
  - 合计 **4,912 部** 写入 `public/data/movies.json` 与 `src/data/movies.json`，文件未压缩 **1.912 MB**（< 2.2MB），不进入 Vite 主 JS Bundle。
- **真实评分口径分离**：
  - 新增电影：`rating / reviewCount` 写入 IMDb 真实 `averageRating / numVotes`，`mrRatingCount / mrAvgRating / mrRatingSum` 写入 MovieLens 32M 全量真实聚合；
  - 爬虫核心 292 部：保留全网 `rating / reviewCount / wishCount / boxOffice`，新增 `mr*` 与全量真实日志对齐（249/292 命中，融合维表共 4,869/4,912 部关联到真实评分）。
- **海报策略**：292 部爬虫核心保留真实直连海报；新增头部高人气 520 部 + 各维度榜首代表片通过 IMDb 官方建议接口补齐真实海报（新增 541 部，合计 **832 部真实海报**），其余长尾影片平滑回退内置影封，杜绝 404 裂图。
- **JSON 体积压缩**：省略默认 `movieUrl`（前端按片名/IMDb 自动拼接）、剔除空值键、`tags` 精选 2–4 个、新增影片不重复写 `real*` 兼容字段。
- **Git 防爆**：`.gitignore` 已忽略 `bigdata/raw/`（含 IMDb 原始 gz 与 `ml-32m.zip`）、`bigdata/data/raw/`、`*.gz`、`*.zip`、`bigdata/data/ratings_full.tsv`；仓库仅保留 1.92MB 全量聚合 gz 与 4.35MB 实跑子集。

## 二、产物与真实统计

- `public/data/movies.json`：**4,912 部**（核心 292 + 新增热门 4,300 + 真实冷门 320），1.912 MB。
- `public/data/mr_pipeline_meta.json`：全量 `totalLogs = 32,000,204`、`mapPairs = 32,000,204`、`totalMovies = 84,432`，并包含 `1 / 10 / 100 / 1000 / 5000` 五档阈值统计与全库 TOP 10。
- `bigdata/data/mr_full_aggregates.tsv.gz`：84,432 部电影真实聚合（约 1.92MB）。
- `bigdata/data/ratings.tsv`：真实分层抽样 4 列 TSV（无表头，**166,294 行 / 4.35MB**，覆盖 10,876 部电影，含 6,214 部 `< 10` 人真实冷门片），供 Java MapReduce / Hadoop Streaming / Hive 直接实跑。
- `bigdata/data/movies_dim.tsv`：4,912 行电影维表（含 `M001`–`M4912`、IMDb/TMDb/MovieLens 映射与海报）。
- `bigdata/data/etl_summary.json`：三源融合、全量日志、抽样、内存与耗时摘要。

### 全量多档阈值真实结果

| 最低评分人数 | 被过滤剔除 | 有效候选 | 全库 TOP 1 |
| --- | ---: | ---: | --- |
| 不过滤（>=1） | 0 | 84,432 | Love, Kennedy（10.00 / 4 人） |
| >= 10（默认） | 52,471 | 31,961 | New York: A Documentary Film（9.00 / 11 人） |
| >= 100 | 72,241 | 12,191 | Planet Earth II（8.89 / 1,956 人） |
| >= 1,000 | 80,035 | 4,397 | Planet Earth II（8.89 / 1,956 人） |
| >= 5,000 | 82,943 | 1,489 | 肖申克的救赎（8.81 / 102,929 人） |

经典片真实评分人数（全量日志）：肖申克 **102,929 人 / 8.81**、教父 **66,440 / 8.63**、黑暗骑士 **59,334 / 8.35**、霸王别姬 **3,887 / 7.81**、控方证人 **2,641 / 8.16**。

## 三、目录与运行

```
bigdata/
├── etl_real_ratings.py            # 三源融合 ETL（流式，峰值内存 133MB）
├── imdb_fusion.py                 # IMDb 官方数据集流式解析 / 均衡选片 / 导演 / akas / 海报
├── data/
│   ├── curated_core_movies.json   # 292 部爬虫精品核心快照（可重复 ETL）
│   ├── ratings.tsv                # 真实 4 列评分子集（Java / Hive / Streaming 实跑）
│   ├── mr_full_aggregates.tsv.gz  # 84,432 部全量真实聚合
│   ├── movies_dim.tsv             # 4,912 部电影维表
│   └── etl_summary.json
├── streaming_python/
│   ├── mapper.py / combiner.py / reducer.py
│   └── run_mr_pipeline.py         # 样本实跑 + 全量聚合扫描 + 回填 movies.json / meta
├── mapreduce_java/                # Java Hadoop MapReduce 工程
├── hive/movie_top10.sql           # HiveQL
├── cache/imdb_posters.json        # IMDb 海报抓取缓存（gitignored cache 目录）
└── raw/                           # ml-32m.zip、imdb 原始 gz（gitignored）
```

```bash
# 1) 三源融合 ETL（首次会自动下载 IMDb 官方 gz 到 bigdata/raw/imdb）
.venv/Scripts/python.exe bigdata/etl_real_ratings.py
# 2) Streaming 样本实跑 + 全量统计 + 回填 movies.json 与 mr_pipeline_meta.json
.venv/Scripts/python.exe bigdata/streaming_python/run_mr_pipeline.py
# 3) 前端构建
npm run build
```

Java / Hive 实跑方式保持不变（输入 `bigdata/data/ratings.tsv`，维表见 `bigdata/data/movies_dim.tsv`）。
