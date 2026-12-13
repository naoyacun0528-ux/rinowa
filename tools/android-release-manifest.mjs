// アプリ内更新の「最新の版の案内」を作る。使い方: node tools/android-release-manifest.mjs 0.24.0 [出力先]
//
// outputs/<版>/rinowa-<版>-release.apk を読み、版・SHA-256・大きさを、APK 自身から取る（build.gradle ではなく、
// 実際に配るファイルから）。取得先は、配布用の download.php（tools/publish.sh と同じ置き場所）。
// 更新内容は outputs/<版>/UPDATE-NOTES.txt（500字まで・任意）。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('usage: node tools/android-release-manifest.mjs <version> [output]');
  process.exit(1);
}
const folder = path.join(repo, 'outputs', version);
const apk = path.join(folder, `rinowa-${version}-release.apk`);
if (!existsSync(apk)) throw new Error(`release APK not found: ${apk}`);

// aapt2 は Android SDK の build-tools にある。無ければ止める（版を推測しない）。
const sdk = process.env.ANDROID_HOME || 'C:/Android/Sdk';
const tools = path.join(sdk, 'build-tools');
const newest = readdirSync(tools).filter((name) => /^\d/.test(name)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
const aapt2 = path.join(tools, newest, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2');
const badging = spawnSync(aapt2, ['dump', 'badging', apk], { encoding: 'utf8' });
if (badging.status !== 0) throw new Error('aapt2 dump badging failed');
const info = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/.exec(badging.stdout);
if (!info) throw new Error('cannot read the APK version');
const [, packageName, versionCode, versionName] = info;
if (packageName !== 'blog.nextlab.echo') throw new Error(`unexpected package: ${packageName}`);
if (versionName !== version) throw new Error(`APK is ${versionName}, not ${version}`);

const slugFile = path.join(repo, 'outputs', '0.6.1', '.download-slug');
const slug = existsSync(slugFile) ? readFileSync(slugFile, 'utf8').trim() : 'dly5sfc4x1';
if (!/^[A-Za-z0-9_-]{1,64}$/.test(slug)) throw new Error('invalid download slug');

const notesFile = path.join(folder, 'UPDATE-NOTES.txt');
const notes = existsSync(notesFile) ? readFileSync(notesFile, 'utf8').trim() : '';
if ([...notes].length > 500) throw new Error('UPDATE-NOTES.txt is longer than 500 characters');

const manifest = {
  versionCode: Number(versionCode),
  versionName,
  sha256: createHash('sha256').update(readFileSync(apk)).digest('hex'),
  size: statSync(apk).size,
  url: `https://echo.nextlab.blog/${slug}/download.php?f=rinowa-${version}-release.apk`,
  notes,
};
const output = process.argv[3] ?? path.join(folder, 'android-release.json');
writeFileSync(output, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`${output}\n  versionCode=${manifest.versionCode} size=${manifest.size} sha256=${manifest.sha256.slice(0, 16)}…`);
