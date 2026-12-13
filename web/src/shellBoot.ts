export const bootCache = "rinowa-boot";
export const bootState = "/rinowa/app/.boot-release";
type Release = { version: string; revision: string };

function valid(value: unknown): value is Release {
  const release = value as Release | null;
  return (
    !!release &&
    /^\d+\.\d+\.\d+$/.test(release.version) &&
    /^[a-f0-9]{20}$/.test(release.revision)
  );
}
function compare(left: string, right: string) {
  const a = left.split(".").map(Number),
    b = right.split(".").map(Number);
  for (let index = 0; index < 3; index++)
    if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/** 全資産の準備後だけ呼ぶ。既存画面を再読込せず、次回起動の公開HTMLだけを切り替える。 */
export async function commitShellBoot(
  release: Release,
  entry: Response,
  ownCache: string,
  canCommit = () => true,
) {
  if (
    !valid(release) ||
    !(await entry.clone().text()).includes(
      `name="rinowa-version" content="${release.version}"`,
    )
  )
    throw new Error("最新版の起動ファイルを確認できませんでした。");
  const check = () => {
    if (!canCommit())
      throw new Error("アップデートを中断しました。もう一度お試しください。");
  };
  const commit = async () => {
    check();
    const boot = await caches.open(bootCache),
      saved = await boot.match(bootState);
    const previous: unknown = saved && (await saved.json());
    if (valid(previous)) {
      const difference = compare(previous.version, release.version);
      if (difference > 0) return;
      if (difference === 0 && previous.revision !== release.revision)
        throw new Error("同じバージョンの更新情報が一致しません。");
    }
    // 旧ワーカーは閉じた後にも旧HTMLを返すことがある。本文・認証・Push・IndexedDBは触らない。
    for (const name of await caches.keys()) {
      if (!name.startsWith("rinowa-shell-") || name === ownCache) continue;
      const old = await caches.open(name);
      for (const request of await old.keys()) {
        const url = new URL(request.url);
        if (
          url.origin !== location.origin ||
          !(
            url.pathname === "/rinowa/app/" ||
            url.pathname === "/rinowa/app/index.html" ||
            /^\/rinowa\/app\/shell-[a-f0-9]{20}\.html$/.test(url.pathname)
          )
        )
          continue;
        const cached = await old.match(request);
        const version =
          cached &&
          (await cached.text()).match(
            /name="rinowa-version" content="(\d+\.\d+\.\d+)"/,
          )?.[1];
        if (version && compare(version, release.version) >= 0) continue;
        check();
        await old.put(request, entry.clone());
      }
    }
    check();
    await boot.put("/rinowa/app/", entry.clone());
    await boot.put(
      bootState,
      new Response(JSON.stringify(release), {
        headers: { "Content-Type": "application/json" },
      }),
    );
  };
  if (navigator.locks)
    await navigator.locks.request("rinowa-shell-commit", commit);
  else await commit();
}
