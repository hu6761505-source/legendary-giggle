# 大数据计算层：GroupLens 千万级真实评分事实表 + MapReduce / Hive TOP 10

本目录不生成任何随机评分数据，所有记录均来自公开真实人类评分。

## 数据来源（GroupLens 官方大库）

| 优先级 | 来源 | 真实量 | 说明 |
| --- | --- | ---: | --- |
| 主 | GroupLens MovieLens `ml-32m.zip`（https://files.grouplens.org/datasets/movielens/ml-32m.zip） | **32,000,204 条评分 · 200,948 位用户 · 84,432 部电影** | `zipfile + io.TextIOWrapper` 流式逐行解析，未按前端 292 部维表做 Inner Join 截断；内存峰值 < 150MB |
| 降级 1 | `ml-25m.zip` | 自动回退 | 下载超时/失败时按顺序自动降级 |
| 降级 2 | `ml-10m.zip` | 自动回退 | 下载超时/失败时按顺序自动降级 |

- 评分换算：MovieLens 原始 `0.5–5.0` 星 ×2 → `1–10` 分；Unix 时间戳转为 UTC `YYYY-MM-DD`。
- 维表关联：`links.csv` 的 `imdbId / tmdbId` + 标准化中英文片名与上映年份三级匹配，将 `M001`–`M292` 维表映射至 MovieLens 真实 `movieId`（249/292 命中）。
- **全量聚合结果**：`bigdata/data/mr_full_aggregates.tsv.gz`（84,432 部电影，约 1.89MB），仅保存每部电影的 `sum_rating / count` 聚合，控制 Git 仓库体积。
- **实跑样例子集**：`bigdata/data/ratings.tsv`，**158,154 行 / 约 4.12MB**，无表头，4 列 `\t` 分隔：
  `用户ID\t电影ID\t评分(1-10)\t评分时间(YYYY-MM-DD)`，覆盖 8,376 部电影（含 7,994 部 `< 10` 人的真实冷门片），供 Java MapReduce / Hadoop Streaming / Hive 直接实跑演示。
  - 用户 ID：`U00001` 起为 MovieLens 真实用户编号；
  - 电影 ID：`M001`–`M292`（已匹配的中文维表）或 `L{mlMovieId}`（未匹配的全库真实电影）。
- `bigdata/raw/`（原始 zip 与解压目录）、`bigdata/data/raw/`、`bigdata/data/ratings_full.tsv` 等超大数据已加入 `.gitignore`，不入库。

## 目录

```
bigdata/
├── etl_real_ratings.py            # 全量流式真实评分 ETL → 全量聚合 gz / 分层抽样 ratings.tsv / movies_dim.tsv / etl_summary.json
├── data/
│   ├── ratings.tsv                # 分层抽样的真实 4 列用户评分子集（无表头，Java / Hive / Streaming 实跑）
│   ├── mr_full_aggregates.tsv.gz  # 全库 84,432 部电影真实聚合（sum/count/avg）
│   ├── movies_dim.tsv             # 电影维表（含 M 编号、IMDb/TMDb/MovieLens 映射、平台属性）
│   └── etl_summary.json           # 采集、全量聚合、多档阈值与抽样摘要
├── streaming_python/
│   ├── mapper.py                  # Map：解析 4 列，过滤非法评分，输出 movie_id \t rating \t 1
│   ├── combiner.py                # Combiner：Map 端本地预聚合 (sum_rating, count)
│   ├── reducer.py                 # Reduce：汇总总分/人数，计算精确平均分
│   └── run_mr_pipeline.py         # 流水线：样本实跑 + 全量聚合成 meta → 多档阈值 TOP10 → Join/回填 movies.json
├── mapreduce_java/                # 标准 Maven Hadoop MapReduce 工程
│   ├── pom.xml
│   └── src/main/java/com/example/movierating/
│       ├── MovieRatingDriver.java
│       ├── RatingMapper.java
│       ├── RatingCombiner.java
│       └── RatingReducer.java
├── hive/movie_top10.sql           # HiveQL：ODS 外部表 → 装载 HDFS → ADS TOP10（注释逐条映射 MR 阶段）
├── cache/                         # 真实接口缓存（IMDb 映射等），加速重跑
└── raw/                           # GroupLens 原始下载与解压目录（已 gitignore）
```

## 本地运行

```bash
# 1) 全量真实评分 ETL（ml-32m 已缓存时不会重复下载）
.venv/Scripts/python.exe bigdata/etl_real_ratings.py

# 2) Streaming 样本实跑 + 全量聚合统计 + 多档阈值元数据 / 回填前端影片
.venv/Scripts/python.exe bigdata/streaming_python/run_mr_pipeline.py

# 3) 前端构建
npm run build
```

## 输出

- `public/data/mr_pipeline_meta.json`：
  - 全量规模：`dataset=ml-32m`、`totalLogs=32,000,204`、`mapPairs=32,000,204`、`totalMovies=84,432`；
  - 多档阈值 `thresholds`：`minCount = 1 / 10 / 100 / 1000 / 5000` 各自对应的 `filteredMovies`、`candidateMovies` 与全库真实 `top10`（例如 `>= 10` 剔除 52,471 部 / 候选 31,961 部；`>= 100` 剔除 72,241 部 / 候选 12,191 部；`>= 5,000` 剔除 82,943 部 / 候选 1,489 部，肖申克以 102,929 人 / 8.81 分回归 TOP 1）；
  - 保留 `ratings.tsv` 真实 Map / Sort / Combiner / Reduce 中间键值对抽样；
  - `< 10` 被剔除高分冷门片代表名单（`filteredMovies` 展示前 30 条，`filteredMoviesSampleNote` 注明共剔除 52,471 部）。
- `public/data/movies.json` 与 `src/data/movies.json`：保持 292 部精品中文维表与完整海报，回填 `mrRatingCount / mrAvgRating / mrRatingSum`（同时同步 `real*` 字段以兼容旧口径）；原有爬虫 `reviewCount / rating` 完整保留不被覆盖。

## Java MapReduce 运行

```bash
cd bigdata/mapreduce_java
mvn clean package
hdfs dfs -mkdir -p /user/hadoop/bigdata/input
hdfs dfs -put -f ../data/ratings.tsv /user/hadoop/bigdata/input/ratings.tsv
hadoop jar target/movie-rating-top10-1.0.0.jar com.example.movierating.MovieRatingDriver \
  /user/hadoop/bigdata/input/ratings.tsv /user/hadoop/bigdata/output/movie_rating_top10
hdfs dfs -cat /user/hadoop/bigdata/output/movie_rating_top10/part-r-00000
```

## Hive 运行

```bash
hdfs dfs -mkdir -p /user/hadoop/bigdata/raw
hdfs dfs -put -f bigdata/data/ratings.tsv /user/hadoop/bigdata/raw/ratings.tsv
hive -f bigdata/hive/movie_top10.sql
```
