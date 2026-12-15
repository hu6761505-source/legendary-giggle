"""从 Trae toolcall 输出文件中提取 markdown 正文并保存。

Toolcall 输出文件格式：纯 markdown（以 `# 起点中文网...` 开头）或带 prompt 输出的文件。
本脚本智能识别 markdown 开头，自动抽取正文，去掉末尾的截断提示和错误文本。
"""
import re
import sys
from pathlib import Path

SKIP_MARKERS = [
    "您的请求已中断",
    "Web应用防护服务",
    "腾讯云WAF",
    "请求UUID",
    "Output too large",
]


def extract_md(text: str) -> str:
    # 找到真正的 markdown 开头
    candidates = []
    for keyword in ["- [人气榜单]", "### 畅销榜", "- 1![](https://", "## ["]:
        idx = text.find(keyword)
        if idx >= 0:
            candidates.append(idx)

    start = min(candidates) if candidates else 0

    # 找到真正的结尾（过滤掉中间的 skip markers 后取最后一个有效段落）
    out = text[start:]

    # 去掉 tail 中的错误提示
    for marker in SKIP_MARKERS:
        idx = out.find(marker)
        if idx >= 0:
            out = out[:idx]

    # 去掉 output size / persisted-output 提示
    out = re.sub(
        r"\s*<persisted-output>\s*.*?</persisted-output>",
        "",
        out,
        flags=re.DOTALL,
    )

    return out.strip() + "\n"


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("用法: python scripts/_extract_md.py <output_file> <save_as>", file=sys.stderr)
        return 1

    src = Path(argv[1])
    dst = Path(argv[2])
    if not src.exists():
        print(f"源文件不存在：{src}", file=sys.stderr)
        return 1

    raw = src.read_text(encoding="utf-8", errors="replace")
    md = extract_md(raw)
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(md, encoding="utf-8")
    print(f"提取 {len(md)} 字符 → {dst}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
