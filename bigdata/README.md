# 大数据计算层：真实用户评分事实表 + MapReduce / Hive TOP 10

本目录不生成任何随机评分数据，所有事实记录均来自公开真实用户评分。

## 数据来源（双渠道真实汇聚）

| 渠道 | 来源 | 真实量 | 换算规则 |
| --- | --- | ---: | --- |
| B（主） | GroupLens MovieLens `ml-latest-small`（610 位真实用户、9742 部电影、100836 条评分） | 映射命中 149 部影片 / 9007 条评分 | `links.csv` 的 `imdbId / tmdbId` 与多平台电影维表对齐；0.5–5.0 星 ×2 → 1–10 分；Unix 时间戳转 UTC `YYYY-MM-DD` |
| A（补充） | 豆瓣移动端公开接口 `/rexxar/api/v2/movie/{id}/interests`（免登录公开真实用户评分） | 9 部头部电影 / 880 条评分 | 5 星制 ×2 → 1–10 分；`create_time` 取前 10 位日期 |

- 当前事实表：`bigdata/data/ratings.tsv`，**9887 行**，无表头，4 列 `\t` 分隔：
  `用户ID\t电影ID\t评分(1-10)\t评分时间(YYYY-MM-DD)`。
- 用户 ID：`U00001` 起为 MovieLens 真实用户编号；`DB<uid>` 为豆瓣真实用户 ID。
- 电影 ID：`M001`–`M292`，与 `bigdata/data/movies_dim.tsv` 一一对应。
- 冷门电影保留：存在评分的 148 部电影中，有 36 部评分人数 `< 10`（如《无间道》9 人、《三块广告牌》8 人），用于验证过滤逻辑；事实表不包含零评分电影。

## 目录

```
bigdata/
├── etl_real_ratings.py            # 双源真实评分 ETL → ratings.tsv / movies_dim.tsv / etl_summary.json
├── data/
│   ├── ratings.tsv                # 真实 4 列用户评分事实表（无表头）
│   ├── movies_dim.tsv             # 电影维表（含 M 编号、IMDb/TMDb/MovieLens 映射、平台属性）
│   └── etl_summary.json           # 采集与映射摘要
├── streaming_python/
│   ├── mapper.py                  # Map：解析 4 列，过滤非法评分，输出 movie_id \t rating \t 1
│   ├── combiner.py                # Combiner：Map 端本地预聚合 (sum_rating, count)
│   ├── reducer.py                 # Reduce：汇总总分/人数，计算精确平均分
│   └── run_mr_pipeline.py         # 流水线：Map → Sort → Combiner → Reduce → Filter(<10) → TOP10 → Join/回填
├── mapreduce_java/                # 标准 Maven Hadoop MapReduce 工程
│   ├── pom.xml
│   └── src/main/java/com/example/movierating/
│       ├── MovieRatingDriver.java
│       ├── RatingMapper.java
│       ├── RatingCombiner.java
│       └── RatingReducer.java
├── hive/movie_top10.sql           # HiveQL：ODS 外部表 → 装载 HDFS → ADS TOP10（注释逐条映射 MR 阶段）
├── cache/                         # 真实接口缓存（IMDb 映射、豆瓣公开评分响应），加速重跑
└── raw/                           # ml-latest-small 原始下载与解压目录
```

## 本地运行

```bash
# 1) 真实评分 ETL（已下载/缓存时不会重复请求接口）
.venv/Scripts/python.exe bigdata/etl_real_ratings.py

# 2) Hadoop Streaming 风格本地流水线（输出元信息 + 回填前端数据）
.venv/Scripts/python.exe bigdata/streaming_python/run_mr_pipeline.py

# 3) 前端构建
npm run build
```

## 输出

- `public/data/mr_pipeline_meta.json`：真实日志条数、Map/Combiner/Reduce 中间键值对抽样与计数、聚合影片数、`< 10` 被过滤数量及代表名单、TOP 10 结果、Join 摘要与校验结果。
- `public/data/movies.json` 与 `src/data/movies.json`：按维表 Join 回填 `dimMovieId`、`realRatingCount`、`realAvgRating`（未命中真实评分的影片为 `0 / null`）。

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
