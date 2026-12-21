package com.example.movierating;

import java.io.IOException;

import org.apache.hadoop.io.LongWritable;
import org.apache.hadoop.io.Text;
import org.apache.hadoop.mapreduce.Mapper;

/**
 * Map 阶段：
 * 输入为 4 列真实评分日志（无表头，\t 分隔）：
 *   user_id    movie_id    rating(1-10)    rating_date(YYYY-MM-DD)
 * 校验列数、movie_id 与评分范围（非 1-10 的非法分值直接丢弃），
 * 以 movie_id 为 Key，输出 (rating, 1) 作为中间值，供 Combiner 预聚合。
 */
public class RatingMapper extends Mapper<LongWritable, Text, Text, Text> {

    private final Text outKey = new Text();
    private final Text outValue = new Text();

    @Override
    protected void map(LongWritable key, Text value, Context context)
            throws IOException, InterruptedException {
        String line = value.toString().trim();
        if (line.isEmpty()) {
            return;
        }
        String[] parts = line.split("\t", -1);
        if (parts.length != 4) {
            return;
        }
        String userId = parts[0].trim();
        String movieId = parts[1].trim();
        String ratingText = parts[2].trim();
        String ratingDate = parts[3].trim();
        if (userId.isEmpty() || movieId.isEmpty() || ratingDate.isEmpty()) {
            return;
        }

        int rating;
        try {
            rating = Integer.parseInt(ratingText);
        } catch (NumberFormatException e) {
            return;
        }
        if (rating < 1 || rating > 10) {
            return;
        }

        outKey.set(movieId);
        outValue.set(rating + ",1");
        context.write(outKey, outValue);
    }
}
