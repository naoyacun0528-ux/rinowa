"""コピーされたコード（同じ行の並び）を探す。使い方: python tools/find-duplicates.py [窓の行数=8]

コメント・空行・import・閉じ括弧だけの行は無視して、窓の行数ぶん同じ並びがあるファイルの組を数える。
数は目安で、見つかったものが直すべきとは限らない（意図して重ねてあるものがある。例: 静的解析がガードを追えない場所の権限確認）。
"""
import collections
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WINDOW = int(sys.argv[1]) if len(sys.argv) > 1 else 8
SKIP_DIRS = {"node_modules", "build", "dist", ".gradle", "outputs", "docs", "design", "site", "research", "ios", ".git", "dist-measure"}
EXT = {".kt", ".ts", ".tsx", ".php", ".mjs"}


def files():
    for base, dirs, names in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in names:
            if os.path.splitext(name)[1] in EXT:
                yield os.path.join(base, name)


def normalized(path):
    out = []
    in_block = False
    for number, line in enumerate(open(path, encoding="utf-8-sig", errors="replace"), 1):
        text = line.strip()
        if in_block:
            if "*/" in text:
                in_block = False
            continue
        if text.startswith("/*"):
            if "*/" not in text:
                in_block = True
            continue
        if not text or text.startswith(("//", "*", "#", "import ", "package ", "use ", "require", "<?php", "declare(")):
            continue
        if len(text) <= 3:  # 閉じ括弧だけの行は一致の根拠にならない
            continue
        out.append((number, re.sub(r"\s+", " ", text)))
    return out


index = collections.defaultdict(list)
per_file = {}
for path in files():
    rows = normalized(path)
    per_file[path] = rows
    for i in range(len(rows) - WINDOW + 1):
        key = hash(tuple(text for _, text in rows[i : i + WINDOW]))
        index[key].append((path, rows[i][0], i))

clusters = []
seen = set()
for key, places in index.items():
    if len(places) < 2:
        continue
    # 同じファイルの隣り合う窓は同じ塊として数える
    anchor = tuple(sorted((p, i // WINDOW) for p, _, i in places))
    if anchor in seen:
        continue
    seen.add(anchor)
    clusters.append(places)

# 重なった窓をつなげて、塊の長さを出す
report = collections.defaultdict(lambda: collections.Counter())
for places in clusters:
    files_here = tuple(sorted({os.path.relpath(p, ROOT) for p, _, _ in places}))
    report[files_here][len(places)] += 1

ranked = sorted(report.items(), key=lambda kv: -sum(kv[1].values()))
for files_here, counts in ranked[:40]:
    print(f"{sum(counts.values()):4d} windows  {' | '.join(files_here)}")
