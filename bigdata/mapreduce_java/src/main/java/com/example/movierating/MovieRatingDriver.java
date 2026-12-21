package com.example.movierating;

import org.apache.hadoop.conf.Configuration;
import org.apache.hadoop.fs.FileSystem;
import org.apache.hadoop.fs.Path;
import org.apache.hadoop.io.Text;
import org.apache.hadoop.mapreduce.Job;
import org.apache.hadoop.mapreduce.lib.input.FileInputFormat;
import org.apache.hadoop.mapreduce.lib.input.TextInputFormat;
import org.apache.hadoop.mapreduce.lib.output.FileOutputFormat;
import org.apache.hadoop.mapreduce.lib.output.TextOutputFormat;

/**
 * 电影评分平均分 TOP 10 · Hadoop MapReduce 驱动类。
 * 输入：HDFS 上的真实 4 列用户评分日志 ratings.tsv（无表头，\t 分隔）。
 * 输出：每行 rank \t movie_id \t avg_rating \t rating_count，共 TOP 10。
 *
 * 打包与运行示例：
 *   mvn clean package
 *   hdfs dfs -put bigdata/data/ratings.tsv /user/hadoop/bigdata/input/ratings.tsv
 *   hadoop jar target/movie-rating-top10-1.0.0.jar com.example.movierating.MovieRatingDriver \
 *       /user/hadoop/bigdata/input/ratings.tsv /user/hadoop/bigdata/output/movie_rating_top10
 */
public class MovieRatingDriver {

    public static void main(String[] args) throws Exception {
        if (args.length < 2) {
            System.err.println("用法: MovieRatingDriver <inputPath> <outputPath>");
            System.exit(2);
        }
        Configuration conf = new Configuration();
        Job job = Job.getInstance(conf, "movie-rating-average-top10");
        job.setJarByClass(MovieRatingDriver.class);

        job.setMapperClass(RatingMapper.class);
        job.setCombinerClass(RatingCombiner.class);
        job.setReducerClass(RatingReducer.class);

        job.setMapOutputKeyClass(Text.class);
        job.setMapOutputValueClass(Text.class);
        job.setOutputKeyClass(Text.class);
        job.setOutputValueClass(Text.class);

        job.setInputFormatClass(TextInputFormat.class);
        job.setOutputFormatClass(TextOutputFormat.class);

        Path inputPath = new Path(args[0]);
        Path outputPath = new Path(args[1]);
        FileSystem fs = outputPath.getFileSystem(conf);
        if (fs.exists(outputPath)) {
            fs.delete(outputPath, true);
        }
        FileInputFormat.addInputPath(job, inputPath);
        FileOutputFormat.setOutputPath(job, outputPath);

        // 仅使用 1 个 Reducer，确保 cleanup 中的全局 TOP10 排序正确
        job.setNumReduceTasks(1);

        System.exit(job.waitForCompletion(true) ? 0 : 1);
    }
}
