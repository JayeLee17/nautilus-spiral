#!/usr/bin/env python3
"""维护者用：从仓库 src/ 编译公开版（main.js / styles.css）并校验无本机私人扩展泄漏。

仓库 src/ 现为唯一源码正本（SSOT）：
- 公开入口：src/entry-public.js -> ./main.js + ./styles.css
- 本机入口：src/entry-local.js  -> .build/local/main.js + .build/local/styles.css
不再在源码中散落 @local 文本行标记，改为编译期入口分离 + 构建后防泄漏校验。
"""
import subprocess
import sys
from pathlib import Path


def main():
    root = Path(__file__).resolve().parent
    subprocess.run(["npm", "run", "build"], cwd=root, check=True)
    subprocess.run(["node", "scripts/check-public.mjs"], cwd=root, check=True)
    if len(sys.argv) >= 3:
        dst = Path(sys.argv[2]).resolve()
        if dst != root:
            dst.mkdir(parents=True, exist_ok=True)
            for name in ("main.js", "styles.css"):
                (dst / name).write_text((root / name).read_text(encoding="utf8"), encoding="utf8")
    print("公开版已从 src/ 编译并校验通过：main.js、styles.css")


if __name__ == "__main__":
    main()
