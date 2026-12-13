// 扱うのは公開しているアプリのファイルだけ。アカウントのデータや IndexedDB は開かない。
export type ShellRelease = { version: string; revision: string };
type ShellFile = { url: string; sha256: string; size: number };
type ShellManifest = ShellRelease & {
  entry: string;
  launch: string;
  files: ShellFile[];
};
import { bootCache, bootState, commitShellBoot } from "./shellBoot";
const stages = new Map<string, Promise<void>>();
export async function bounded<T>(
  task: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function validRelease(value: unknown): value is ShellRelease {
  const release = value as ShellRelease | null;
  return (
    !!release &&
    /^\d+\.\d+\.\d+$/.test(release.version) &&
    /^[a-f0-9]{20}$/.test(release.revision)
  );
}
/**
 * ダウンロード。全体の時間ではなく「止まっていないか」で打ち切る。
 *
 * 以前は1ファイル15秒で打ち切っていたので、遅い回線では、約8MBの暗号ライブラリが永久に終わらず、
 * 更新できなかった（8MBを15秒で受けるには約4Mbpsが要る）。いまは、受け取りが20秒間まったく進まないときだけ止める。
 * 受け取れたファイルは版ごとの保存先に残るので、失敗しても次の試行は続きから進む。
 */
async function download(url: string): Promise<Response> {
  const stalled = "ダウンロードが止まりました。もう一度お試しください。";
  const controller = new AbortController();
  let stall: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    clearTimeout(stall);
    stall = setTimeout(() => controller.abort(), 20000);
  };
  watch();
  try {
    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!response.ok)
      throw new Error("最新版を取得できませんでした。もう一度お試しください。");
    const reader = response.body?.getReader();
    let body: BlobPart;
    if (reader) {
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        watch();
      }
      body = new Blob(chunks as BlobPart[]);
    } else body = await response.arrayBuffer();
    return new Response(body, { headers: response.headers, status: response.status });
  } catch (error) {
    if (controller.signal.aborted) throw new Error(stalled);
    throw error;
  } finally {
    clearTimeout(stall);
  }
}
export async function latestShellRelease(): Promise<ShellRelease> {
  const response = await download(
    `/rinowa/update/release.php?check=${Date.now()}`,
  );
  const release: unknown = await response.json();
  if (!validRelease(release))
    throw new Error("アップデート情報を確認できませんでした。");
  return release;
}
async function verified(
  response: Response | undefined,
  file: ShellFile,
): Promise<boolean> {
  if (!response?.ok) return false;
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== file.size) return false;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("") === file.sha256
  );
}
export function stageShell(
  release: ShellRelease,
  progress?: (done: number, total: number) => void,
): Promise<void> {
  if (!validRelease(release))
    return Promise.reject(
      new Error("アップデート情報を確認できませんでした。"),
    );
  const previous = stages.get(release.revision);
  if (previous) return previous;
  let abandoned = false;
  const task = bounded(
    (async () => {
      const manifest = (await (
        await download(`/rinowa/update/files-${release.revision}.json`)
      ).json()) as ShellManifest;
      if (
        !validRelease(manifest) ||
        manifest.version !== release.version ||
        manifest.revision !== release.revision ||
        manifest.entry !== `/rinowa/app/shell-${release.revision}.html` ||
        manifest.launch !== `/rinowa/app/launch-${release.revision}.html` ||
        !Array.isArray(manifest.files) ||
        manifest.files.length < 3 ||
        manifest.files.length > 100 ||
        manifest.files.some(
          (file) =>
            !/^\/rinowa\/app\/(assets\/)?[A-Za-z0-9_.-]+$/.test(file.url) ||
            !/^[a-f0-9]{64}$/.test(file.sha256) ||
            !Number.isInteger(file.size) ||
            file.size < 0 ||
            file.size > 32000000,
        ) ||
        !manifest.files.some((file) => file.url === manifest.entry) ||
        !manifest.files.some((file) => file.url === manifest.launch)
      ) {
        throw new Error("アップデート情報を確認できませんでした。");
      }
      const name = `rinowa-shell-${release.revision}`;
      let cache = await bounded(
        caches.open(name),
        8000,
        "保存の準備が止まりました。もう一度お試しください。",
      );
      let done = 0,
        cursor = 0;
      progress?.(done, manifest.files.length);
      await Promise.all(
        [0, 1, 2].map(async () => {
          while (cursor < manifest.files.length) {
            const file = manifest.files[cursor++];
            if (!(await verified(await cache.match(file.url), file))) {
              const response = await download(
                `/rinowa/update/file.php?revision=${release.revision}&name=${encodeURIComponent(file.url.slice("/rinowa/app/".length))}`,
              );
              if (!(await verified(response.clone(), file)))
                throw new Error(
                  "取得した最新版を確認できませんでした。もう一度お試しください。",
                );
              await bounded(
                cache.put(file.url, response),
                8000,
                "最新版を保存できませんでした。もう一度お試しください。",
              );
            }
            progress?.(++done, manifest.files.length);
          }
        }),
      );
      // ダウンロードの間に、古い worker がキャッシュを消したかもしれない。
      cache = await caches.open(name);
      for (const file of manifest.files)
        if (!(await verified(await cache.match(file.url), file)))
          throw new Error(
            "最新版の保存が中断されました。もう一度お試しください。",
          );
      const entry = (await cache.match(manifest.entry))!;
      if (
        !(await entry.clone().text()).includes(
          `name="rinowa-version" content="${release.version}"`,
        )
      )
        throw new Error("最新版の起動ファイルを確認できませんでした。");
      await commitShellBoot(release, entry, name, () => !abandoned);
    })(),
    // 進んでいる限りは待つ（止まったときは download が20秒で打ち切る）。
    1200000,
    "最新版の保存に時間がかかっています。もう一度お試しください。",
  ).finally(() => {
    abandoned = true;
    stages.delete(release.revision);
  });
  stages.set(release.revision, task);
  return task;
}
export async function startShellWorker(
  release: ShellRelease,
  activate = false,
): Promise<boolean> {
  if (!("serviceWorker" in navigator)) return false;
  try {
    const registration = await bounded(
      navigator.serviceWorker.register(
        `/rinowa/app/worker-${release.revision}.js`,
        { scope: "/rinowa/app/", updateViaCache: "none" },
      ),
      3000,
      "worker registration timeout",
    );
    if (activate && registration.installing) {
      const worker = registration.installing;
      await bounded(
        new Promise<void>((resolve) => {
          const changed = () => {
            if (
              worker.state === "installed" ||
              worker.state === "activated" ||
              worker.state === "redundant"
            ) {
              worker.removeEventListener("statechange", changed);
              resolve();
            }
          };
          worker.addEventListener("statechange", changed);
          changed();
        }),
        5000,
        "worker installation timeout",
      );
    }
    const waiting = registration.waiting;
    if (
      activate &&
      waiting?.scriptURL.endsWith(`/worker-${release.revision}.js`)
    ) {
      const active = bounded(
        new Promise<void>((resolve) => {
          const changed = () => {
            if (
              waiting.state === "activated" ||
              waiting.state === "redundant"
            ) {
              waiting.removeEventListener("statechange", changed);
              resolve();
            }
          };
          waiting.addEventListener("statechange", changed);
          changed();
        }),
        3000,
        "worker activation timeout",
      );
      waiting.postMessage({ type: "rinowa-activate" });
      await active;
    }
    return (
      !!registration.active?.scriptURL.endsWith(
        `/worker-${release.revision}.js`,
      ) && registration.active.state === "activated"
    );
  } catch {
    return false;
  }
}
export function shellLaunch(release: ShellRelease) {
  return `/rinowa/app/launch-${release.revision}.html`;
}
export async function preparedShellRelease(): Promise<ShellRelease | null> {
  try {
    const response = await (await caches.open(bootCache)).match(bootState);
    const release: unknown = response && (await response.json());
    return validRelease(release) ? release : null;
  } catch {
    return null;
  }
}
