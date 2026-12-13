import { friendlyMessage } from "./errorText";
import { latestShellRelease, preparedShellRelease, shellLaunch, stageShell, startShellWorker } from './shellUpdate';
const status = document.getElementById('status')!, retry = document.getElementById('retry')!, open = document.getElementById('open') as HTMLAnchorElement;
let running = false;
async function update() {
  if (running) return;
  running = true; retry.hidden = true; open.hidden = true; document.getElementById('worker-note')!.hidden = true;
  try {
    status.textContent = '最新版を確認しています…';
    let release = await latestShellRelease();
    document.getElementById('version')!.textContent = `Web ${release.version}`;
    await stageShell(release, (done, total) => { status.textContent = `最新版を保存しています… ${done}/${total}`; });
    release = await preparedShellRelease() ?? release;
    document.getElementById('version')!.textContent = `Web ${release.version}`;
    // ブラウザの登録が止まっていても、確かめ済みのコードの起動は止めない。
    const workerReady = await startShellWorker(release, true);
    status.textContent = '更新しました。';
    document.querySelector('h1')!.textContent = '最新版を使えます';
    open.href = `${shellLaunch(release)}?updated=${encodeURIComponent(release.version)}`;
    open.hidden = false;
    if (!workerReady) {
      const note = document.getElementById('worker-note')!;
      note.textContent = 'アプリ本体は更新済みです。通知用の更新処理は、ブラウザの再起動後に再試行します。'; note.hidden = false;
    }
  } catch (error) {
    status.textContent = friendlyMessage(error, '更新を完了できませんでした。もう一度お試しください。');
    retry.hidden = false;
  } finally { running = false; }
}
retry.addEventListener('click', () => { void update(); });
void update();
