import { useEffect } from 'react';
import { newerRelease, parseRelease, watchWebRelease, type WebRelease } from './releaseSignal';
import { latestShellRelease, preparedShellRelease, shellLaunch, stageShell, startShellWorker } from './shellUpdate';
declare const __APP_VERSION__: string;
const tasks = new Set<symbol>();
let resumeStaging = () => {};
export function holdUpdate() {
  const task = Symbol(); tasks.add(task);
  return () => { tasks.delete(task); if (!tasks.size) resumeStaging(); };
}
export function useUpdateBlocker(blocked: boolean) {
  useEffect(() => blocked ? holdUpdate() : undefined, [blocked]);
}
export async function checkWebUpdate() { return latestShellRelease(); }
export async function applyWebUpdate(release: WebRelease) {
  if (tasks.size) throw new Error('送信・通話・保存が終わってからアップデートしてください。');
  const valid = parseRelease(release); if (!valid) throw new Error('アップデート情報を確認できませんでした');
  await stageShell(valid);
  const prepared = await preparedShellRelease() ?? valid;
  await startShellWorker(prepared, true);
  // 手動の更新だけ。ブラウザ側の処理待ちでこの起動を止めない。
  location.replace(`${shellLaunch(prepared)}${location.search}${location.hash}`);
}
if (import.meta.env.PROD) {
  void preparedShellRelease().then(async prepared => {
    if (prepared?.version !== __APP_VERSION__) return;
    if (/\/(shell|launch)-[a-f0-9]{20}\.html$/.test(location.pathname)) history.replaceState(history.state, '', `${import.meta.env.BASE_URL}${location.search}${location.hash}`);
    await startShellWorker(prepared, true);
  });
  let wanted: WebRelease | undefined, updating = false, failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const update = async () => {
    if (!wanted || updating || tasks.size || document.visibilityState !== 'visible' || !navigator.onLine) return;
    updating = true; clearTimeout(retry);
    const target = wanted;
    try {
      await stageShell(target);
      void startShellWorker(target);
      if (wanted === target) wanted = undefined;
      failures = 0;
    } catch { /* Keep the current page; retry only a known failed download. */ }
    finally {
      updating = false;
      if (wanted) retry = setTimeout(() => { void update(); }, Math.min(60000, 2000 * 2 ** Math.min(failures++, 5)));
    }
  };
  const receive = (release: WebRelease) => {
    if (!newerRelease(release.version, __APP_VERSION__)) return;
    wanted = release; failures = 0; void update();
  };
  const wake = () => { if (wanted) void update(); };
  resumeStaging = wake;
  // 登録とは関係なく、すぐに購読する。起動時にも HTTPS で一度確かめる。
  // 公開の知らせが届かなくても、更新が止まらないように。
  watchWebRelease(receive);
  void latestShellRelease().then(receive).catch(() => {});
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);
  document.addEventListener('visibilitychange', wake);
}
