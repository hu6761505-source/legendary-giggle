# 电影数据采集清洗管道（`scraper/`）

与前端共享 `src/types/movie.ts` 定义的 17 字段电影数据契约，输出 `movies.json` / `movies.csv` 四件套并同步到
`public/data/`、`src/data/` 与 `data_pipeline/exported/`。

## 模块

```
scraper/
├── seed_movies.py / seed_movies_data*.py  # 292 部电影种子数据生成器
├── config.py                 # 路径、平台 / 类型 / 大区 / 国家枚举、字段别名、门禁阈值
├── models.py                 # MovieRecord / RawMovieDraft / DatasetMeta / SnapshotDiff
├── derive.py                 # wishCount / boxOffice / country / movieUrl 确定性推导（与前端一致）
├── cleaner.py                # 中文数值 / 枚举 / 标签 / 类型 / 月份清洗与补全
├── diff_engine.py            # 两期快照差分：新上榜 / 热度飙升 / 掉榜 / 名次变化
├── exporter.py               # 原子导出 JSON / UTF-8-SIG CSV / 元信息 / 异动快照 / 兜底样本
├── validate_export.py        # 导出质量门禁 CLI
├── pipeline.py               # 清洗 → 质量门禁 → 差分 → 导出 → 二次校验
├── main.py                   # CLI：run / seed / validate
├── storage.py                # 同目录临时文件 + os.replace 原子写入
└── tests/test_movie_pipeline.py
```

## 命令

```bash
# 生成种子数据集并同步前端四件套
python scraper/seed_movies.py

# 运行完整管道（清洗 + 导出 + 同步 + 门禁）
python -m scraper.main run

# 仅校验导出
python -m scraper.main validate

# 测试
python -m pytest scraper/tests -q
```

## 清洗规则

- **标签**：多分隔符解析、严格去重，过滤「热门 / 推荐 / 高分 / 未知 / 缺少 / 精品 / 榜单」等噪音词与泛化占位词；不足 2 个时按主类型补足，最多保留 4 个。
- **数值**：支持 `1,234,567`、`128.4万`、`1.2亿`；5 分制评分自动 ×2 并保留 1 位小数。
- **字段兼容**：同时接受电影契约字段与旧版小说字段别名（`author→director`、`readingCount→reviewCount`、`wordCount→duration`、`publishMonth→releaseMonth`）。
- **补全**：`wishCount`、`boxOffice`、`country`、`movieUrl`、`regionGroup` 缺失时按稳定哈希与评价人数 / 评分 / 类型确定性推导，越界自动收敛。
- **去重**：按 `platform + title + director` 去重，脏数据逐行跳过并汇总原因。

## 质量门禁

- 有效记录数不低于阈值（默认 10，可用 `MIN_EXPORT_RECORDS` 或 `--min-records` 覆盖），脏数据比例 ≤ 50%。
- 校验 17 字段契约、id 唯一性、类型 / 大区 / 状态枚举、评分 0–10、片长 5–400 分钟、`releaseYear` 与 `releaseMonth` 一致、国家与大区匹配、标签不含噪音词、平台配额上限。
- 校验 `dataset_meta.json` 总数与 `snapshot_diff.json` 增量计算一致性。

数据为公开榜单口径的整理样本，评分 / 评价人数 / 票房为近似值，仅用于可视化学习研究。
