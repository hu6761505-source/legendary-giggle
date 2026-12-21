-- =====================================================================
-- 电影评分平均分 TOP 10 · Hive 数据仓库实现
-- 输入：真实 4 列用户评分日志 ratings.tsv
-- 列格式：user_id \t movie_id \t rating(1-10) \t rating_date(YYYY-MM-DD)，无表头
-- 说明：ratings.tsv 由 bigdata/etl_real_ratings.py 汇聚
--       GroupLens MovieLens 真实人类评分（0.5-5.0 ×2）与豆瓣公开真实评分（5 星 ×2）生成。
-- =====================================================================

CREATE DATABASE IF NOT EXISTS movie_dw;
USE movie_dw;

-- 上传真实日志到 HDFS：
--   hdfs dfs -mkdir -p /user/hadoop/bigdata/raw /user/hadoop/bigdata/ods/movie_ratings
--   hdfs dfs -put -f bigdata/data/ratings.tsv /user/hadoop/bigdata/raw/ratings.tsv

-- ---------------------------------------------------------------------
-- 1. ODS 层：外部表直接映射 HDFS 上的真实评分日志
--    FIELDS TERMINATED BY '\t' 对应 MapReduce Map 阶段按 \t 切分 4 列。
--    表为 EXTERNAL，删除表不会删除 HDFS 原始日志。
-- ---------------------------------------------------------------------
CREATE EXTERNAL TABLE IF NOT EXISTS ods_movie_ratings (
  user_id      STRING COMMENT '用户ID（U00001 形式为 MovieLens 真实用户，DB 前缀为豆瓣真实用户）',
  movie_id     STRING COMMENT '电影ID（M001 形式，对应 bigdata/data/movies_dim.tsv）',
  rating       INT    COMMENT '用户评分，1-10 整数',
  rating_time  STRING COMMENT '评分日期 YYYY-MM-DD'
)
COMMENT 'ODS 层：真实用户评分事实表（4 列原始日志）'
ROW FORMAT DELIMITED
FIELDS TERMINATED BY '\t'
STORED AS TEXTFILE
LOCATION '/user/hadoop/bigdata/ods/movie_ratings';

-- ---------------------------------------------------------------------
-- 2. 装载 HDFS 真实日志
--    LOAD DATA INPATH 将 /user/hadoop/bigdata/raw/ratings.tsv 移动至表目录。
-- ---------------------------------------------------------------------
LOAD DATA INPATH '/user/hadoop/bigdata/raw/ratings.tsv'
OVERWRITE INTO TABLE ods_movie_ratings;

-- 可选：校验原始日志装载行数与样例
-- SELECT COUNT(*) AS real_log_rows FROM ods_movie_ratings;
-- SELECT * FROM ods_movie_ratings LIMIT 10;

-- ---------------------------------------------------------------------
-- 3. ADS 层：结果表（电影评分平均分 TOP 10）
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ads_movie_rating_top10 (
  movie_id     STRING COMMENT '电影ID',
  avg_rating   DOUBLE COMMENT '平均分（精确总分 / 评分人数，保留 4 位小数）',
  rating_cnt   BIGINT COMMENT '参与评分人数（>= 10）'
)
COMMENT 'ADS 层：评分人数 >= 10 的电影评分平均分 TOP 10'
ROW FORMAT DELIMITED
FIELDS TERMINATED BY '\t'
STORED AS TEXTFILE;

-- ---------------------------------------------------------------------
-- 4. 核心计算：等价于 MapReduce 的 Map -> Combiner -> Shuffle -> Reduce -> TOP10
--
--    SQL 子句与 MapReduce 阶段的对应关系：
--    [Map]      WHERE rating BETWEEN 1 AND 10
--               → 与 RatingMapper 清洗非法分值（非 1-10）一一对应；
--                 同时按 movie_id 作为 Key，rating 作为 Value 发出一行记录。
--    [Combiner] 无显式 SQL 子句；Hive 会依据下推聚合在 Map 端做局部 SUM/COUNT 预聚合，
--               → 对应 RatingCombiner 的 (sum_rating, count) 本地预聚合。
--    [Shuffle]  GROUP BY movie_id
--               → 对应 Map 输出按 movie_id 分区、排序并分组（Shuffle & Sort）。
--    [Reduce]   AVG(rating)、COUNT(*)
--               → 对应 RatingReducer 汇总 sum_rating 与 count，
--                 平均分 = SUM(rating) / COUNT(*)（与 sum / count 精确等价）。
--    [Filter]   HAVING COUNT(*) >= 10
--               → 对应 RatingReducer 中严格过滤评分人数 < 10 的冷门电影。
--    [TOP10]    ORDER BY avg_rating DESC, rating_cnt DESC LIMIT 10
--               → 对应 RatingReducer.cleanup() 中按平均分降序、同分按人数降序取前 10；
--                 Hive 由单个 Reducer 完成最终全局排序与 LIMIT。
-- ---------------------------------------------------------------------
INSERT OVERWRITE TABLE ads_movie_rating_top10
SELECT
  movie_id,
  ROUND(AVG(rating), 4) AS avg_rating,
  COUNT(*)              AS rating_cnt
FROM ods_movie_ratings
WHERE rating BETWEEN 1 AND 10
GROUP BY movie_id
HAVING COUNT(*) >= 10
ORDER BY avg_rating DESC, rating_cnt DESC
LIMIT 10;

-- 查看结果
SELECT movie_id, avg_rating, rating_cnt
FROM ads_movie_rating_top10
ORDER BY avg_rating DESC, rating_cnt DESC;

-- 可选：与多平台电影维表 Join，得到片名 / 导演 / 平台等展示字段
-- （movies_dim.tsv 导入 Hive 外部表 ods_movies_dim 后使用）
-- SELECT t.movie_id, d.title, d.director, d.platform, d.region_group, d.category,
--        t.avg_rating, t.rating_cnt
-- FROM ads_movie_rating_top10 t
-- LEFT JOIN ods_movies_dim d ON t.movie_id = d.movie_id
-- ORDER BY t.avg_rating DESC, t.rating_cnt DESC;
