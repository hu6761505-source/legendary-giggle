package com.example.movierating;

import java.io.IOException;

import org.apache.hadoop.io.Text;
import org.apache.hadoop.mapreduce.Reducer;

/**
 * Combiner 阶段：Map 端本地预聚合。
 * 输入：movie_id -> ["rating,1", ...]
 * 输出：movie_id -> "sum_rating,count"
 * 由于求和与计数都满足结合律，Combiner 输出与 Mapper 输出使用同一套文本协议，
 * Reducer 无需区分是否经过 Combiner。
 */
public class RatingCombiner extends Reducer<Text, Text, Text, Text> {

    private final Text outValue = new Text();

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
                // 非法中间值直接忽略，避免污染聚合结果
            }
        }
        if (count > 0) {
            outValue.set(sum + "," + count);
            context.write(key, outValue);
        }
    }
}
