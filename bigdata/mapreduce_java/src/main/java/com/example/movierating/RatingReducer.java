package com.example.movierating;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

import org.apache.hadoop.io.Text;
import org.apache.hadoop.mapreduce.Reducer;

/**
 * Reduce 阶段：
 * 1) 汇总每部电影的总分 sum_rating 与总评分人数 count，计算精确平均分 avg = sum / count；
 * 2) 严格过滤评分人数 < 10 的电影；
 * 3) 在 cleanup() 中按平均分降序（同分按人数降序、再按 movie_id 升序）输出 TOP 10。
 * 输出格式：rank \t movie_id \t avg_rating \t rating_count
 */
public class RatingReducer extends Reducer<Text, Text, Text, Text> {

    private static final int MIN_RATING_COUNT = 10;
    private static final int TOP_N = 10;

    private static class MovieStat {
        final String movieId;
        final long sumRating;
        final long ratingCount;
        final double avgRating;

        MovieStat(String movieId, long sumRating, long ratingCount) {
            this.movieId = movieId;
            this.sumRating = sumRating;
            this.ratingCount = ratingCount;
            this.avgRating = ratingCount == 0 ? 0.0 : (double) sumRating / (double) ratingCount;
        }
    }

    private final List<MovieStat> topCandidates = new ArrayList<>();

    @Override
    protected void reduce(Text key, Iterable<Text> values, Context context)
            throws IOException, InterruptedException {
        long sum = 0L;
        long count = 0L;
        for (Text value : values) {
            String[] pair = value.toString().split(",", -1);
            if (pair.length != 2) {
                continue;
            }
            try {
                sum += Long.parseLong(pair[0].trim());
                count += Long.parseLong(pair[1].trim());
            } catch (NumberFormatException ignored) {
                // 非法中间值忽略
            }
        }
        // 严格过滤评分人数少于 10 的冷门电影
        if (count >= MIN_RATING_COUNT) {
            topCandidates.add(new MovieStat(key.toString(), sum, count));
        }
    }

    @Override
    protected void cleanup(Context context) throws IOException, InterruptedException {
        topCandidates.sort(new Comparator<MovieStat>() {
            @Override
            public int compare(MovieStat left, MovieStat right) {
                int byAvg = Double.compare(right.avgRating, left.avgRating);
                if (byAvg != 0) {
                    return byAvg;
                }
                int byCount = Long.compare(right.ratingCount, left.ratingCount);
                if (byCount != 0) {
                    return byCount;
                }
                return left.movieId.compareTo(right.movieId);
            }
        });

        int limit = Math.min(TOP_N, topCandidates.size());
        for (int i = 0; i < limit; i++) {
            MovieStat stat = topCandidates.get(i);
            String rank = String.format("%02d", i + 1);
            String detail = stat.movieId + "\t" + String.format("%.4f", stat.avgRating)
                    + "\t" + stat.ratingCount;
            context.write(new Text(rank), new Text(detail));
        }
    }
}
