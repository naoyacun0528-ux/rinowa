"""宣言があるだけで、どこからも使われていない名前を探す。使い方: python -X utf8 tools/find-unused.py

同じ名前が全ソース（試験も含む）に1回しか出てこないものを挙げる。Android の onXxx のような、
OS やライブラリが呼ぶ関数・リソース名・反射で使うものも出るので、消す前に人が確かめる。
"""
import os
import re
import collections

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP = {"node_modules", "build", "dist", ".gradle", "outputs", "docs", "design", "site", "research", "ios", ".git", "dist-measure"}
files = []
for base, dirs, names in os.walk(ROOT):
    dirs[:] = [d for d in dirs if d not in SKIP]
    for n in names:
        if os.path.splitext(n)[1] in (".kt", ".ts", ".tsx", ".php", ".mjs", ".xml", ".kts"):
            files.append(os.path.join(base, n))

text = {p: open(p, encoding="utf-8-sig", errors="replace").read() for p in files}
word = re.compile(r"[A-Za-z_][A-Za-z0-9_]{3,}")
count = collections.Counter()
for t in text.values():
    count.update(word.findall(t))

decl_kt = re.compile(r"^\s*(?:(?:private|internal|public|protected|override|suspend|inline|data|sealed|enum|open|abstract|const|lateinit|@\w+(?:\([^)]*\))?)\s+)*(?:fun|class|object|interface|val|var)\s+(?:<[^>]*>\s*)?(?:[A-Za-z0-9_.<>?]+\.)?([A-Za-z_][A-Za-z0-9_]*)", re.M)
decl_ts = re.compile(r"^\s*(?:export\s+)?(?:async\s+)?(?:function|const|class|type|interface)\s+([A-Za-z_][A-Za-z0-9_]*)", re.M)
decl_php = re.compile(r"^\s*(?:public\s+|private\s+|static\s+)*function\s+([A-Za-z_][A-Za-z0-9_]*)", re.M)

out = collections.defaultdict(list)
for p, t in text.items():
    ext = os.path.splitext(p)[1]
    if "test" in p.lower():
        continue
    rgx = decl_kt if ext == ".kt" else decl_ts if ext in (".ts", ".tsx", ".mjs") else decl_php if ext == ".php" else None
    if rgx is None:
        continue
    for m in rgx.finditer(t):
        name = m.group(1)
        if len(name) < 4 or count[name] != 1:
            continue
        line = t.count("\n", 0, m.start()) + 1
        out[os.path.relpath(p, ROOT)].append((line, name))

total = 0
for path in sorted(out):
    for line, name in out[path]:
        print(f"{path}:{line}  {name}")
        total += 1
print("TOTAL", total)
