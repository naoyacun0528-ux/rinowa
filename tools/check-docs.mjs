// 「現在地」を書く文書が、いまのコードの版と合っているかを確かめる。
//
// 文書は何度も古いまま残ってきた。版を上げたあとに誰も開き直さないから。
// ここで決めるのは「現在地の文書」だけ。過去の記録（版ごとの修正記録など）は、
// その時点の版が書いてあるのが正しいので対象にしない。
//
// 各文書の先頭近くに次の印を置く。版を上げたら、文書の中身を読み直して印も直す。
//   <!-- docs-current: android=0.23.7 web=3.2.9 -->
// 印の版がコードと違えば失敗する。印だけ書き換えて中身を直さないのは、人の責任。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const repo = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(repo, path), "utf8");

const android = /versionName = "([^"]+)"/.exec(read("android/app/build.gradle.kts"))?.[1];
const web = JSON.parse(read("web/package.json")).version;
if (!android || !web) throw new Error("コードの版を読めません");

const current = [
  "docs/CURRENT_STATUS.md",
  "docs/ROADMAP.md",
  "docs/STATE.md",
  "docs/RINOWA_OVERVIEW.md",
  "docs/AUDIT_REMEDIATION_2026_10_09.md",
  "docs/AUDIT_CODE_FOLLOWUP_2026_10_10.md",
];

let bad = 0;
for (const path of current) {
  const mark = /<!-- docs-current: android=(\S+) web=(\S+) -->/.exec(read(path));
  if (!mark) {
    console.error(`NG ${path}: 印（docs-current）がありません`);
    bad++;
  } else if (mark[1] !== android || mark[2] !== web) {
    console.error(`NG ${path}: 印は android=${mark[1]} web=${mark[2]}、コードは android=${android} web=${web}。中身を読み直してから印を直してください`);
    bad++;
  }
}
if (bad) process.exit(1);
console.log(`PASS 現在地の文書${current.length}件が、Android ${android} / Web ${web} に合っている`);
