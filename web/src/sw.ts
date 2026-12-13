/// <reference lib="webworker" />
import { initializeApp } from "firebase/app";
import { getMessaging, onBackgroundMessage } from "firebase/messaging/sw";
import config from "./firebase-config.json";
import { notificationPreview } from "./pushPreview";
import { pushSettings } from "./pushStorage";
import { getAuth } from "firebase/auth";
import { relayVideoRange } from "./swVideo";
import { commitShellBoot } from "./shellBoot";
declare const self: ServiceWorkerGlobalScope;
declare const __SHELL_FILES__: string[];
declare const __SHELL_REVISION__: string;
declare const __SHELL_ENTRY__: string;
declare const __APP_VERSION__: string;
const shellCache = `rinowa-shell-${__SHELL_REVISION__}`;
const shellFiles = new Set(__SHELL_FILES__);
let shellPreparation: Promise<Cache> | undefined;
// 古い worker は、インストールが終わったあとでもこちらのキャッシュを消すことがある。
// だから worker の版だけでは、その版が起動できる状態とは言えない。
function readyShell(force = false): Promise<Cache> {
  if (shellPreparation) return shellPreparation;
  const task = (async () => {
    let cache = await caches.open(shellCache);
    const keys = new Set(
      (await cache.keys()).map((request) => new URL(request.url).pathname),
    );
    const entry = await cache.match(__SHELL_ENTRY__);
    const validEntry =
      entry &&
      (await entry.text()).includes(
        `name="rinowa-version" content="${__APP_VERSION__}"`,
      );
    if (
      force ||
      !validEntry ||
      __SHELL_FILES__.some((path) => !keys.has(path))
    ) {
      await cache.addAll(
        __SHELL_FILES__.map((url) => new Request(url, { cache: "reload" })),
      );
      // 取得中に消されると、開いた Cache は名前から切り離される。
      // 成功と言う前に、名前で開き直して確かめる。
      cache = await caches.open(shellCache);
      const saved = new Set(
        (await cache.keys()).map((request) => new URL(request.url).pathname),
      );
      const savedEntry = await cache.match(__SHELL_ENTRY__);
      if (
        __SHELL_FILES__.some((path) => !saved.has(path)) ||
        !savedEntry ||
        !(await savedEntry.text()).includes(
          `name="rinowa-version" content="${__APP_VERSION__}"`,
        )
      ) {
        throw new Error("Application shell is incomplete");
      }
    }
    return cache;
  })();
  shellPreparation = task;
  void task
    .finally(() => {
      if (shellPreparation === task) shellPreparation = undefined;
    })
    .catch(() => {});
  return task;
}
async function pruneShells() {
  // インストール中・待機中の版が詰めているキャッシュは消さない。
  for (const name of await caches.keys()) {
    if (self.registration.installing || self.registration.waiting) return;
    if (!name.startsWith("rinowa-shell-") || name === shellCache) continue;
    const cache = await caches.open(name);
    const entry = (await cache.keys()).find((request) =>
      /\/shell-[a-f0-9]{20}\.html$/.test(new URL(request.url).pathname),
    );
    const response = entry && (await cache.match(entry));
    const version =
      response &&
      (await response.text()).match(
        /name="rinowa-version" content="(\d+\.\d+\.\d+)"/,
      )?.[1];
    // 登録の状態はインストールと競合しうる。確かに古いと分かる印付きのものだけ消し、
    // 途中のものや、印の無い古いキャッシュは残す。
    if (!version) continue;
    const candidate = version.split(".").map(Number),
      current = __APP_VERSION__.split(".").map(Number);
    const different = candidate.findIndex(
      (part, index) => part !== current[index],
    );
    if (different >= 0 && candidate[different] < current[different])
      await caches.delete(name);
  }
}

// 開いているページがある間は、新しい worker を待たせる。controllerchange で
// 再読み込みする古いアプリのコードでも、途中で中断させない。
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await readyShell(true);
      const entry = await cache.match(__SHELL_ENTRY__);
      if (!entry) throw new Error("Application shell is incomplete");
      await commitShellBoot(
        { version: __APP_VERSION__, revision: __SHELL_REVISION__ },
        entry,
        shellCache,
      );
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      if (
        !windows.some((client) =>
          new URL(client.url).pathname.startsWith("/rinowa/app/"),
        )
      ) {
        await pruneShells();
      }
    })(),
  ),
);
function stagedEntry() {
  const worker = self.registration.waiting;
  if (!worker) return Promise.resolve<Response | undefined>(undefined);
  return new Promise<Response | undefined>((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(undefined);
    }, 1500);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      const revision = event.data?.revision;
      if (typeof revision !== "string" || !/^[a-f0-9]{20}$/.test(revision)) {
        resolve(undefined);
        return;
      }
      // 待機に入るのは、変わらない本体を全部キャッシュしたあとだけ。
      // 次に開いたときに、今の worker がそれを返す。
      void caches
        .open(`rinowa-shell-${revision}`)
        .then((cache) => cache.match(`/rinowa/app/shell-${revision}.html`))
        .then(resolve, () => resolve(undefined));
    };
    worker.postMessage({ type: "rinowa-release" }, [channel.port2]);
  });
}
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const video = /^\/rinowa\/app\/_media\/([a-f0-9]{32})\.mp4$/.exec(
    url.pathname,
  );
  if (
    url.origin === self.location.origin &&
    video &&
    ["GET", "HEAD"].includes(event.request.method)
  ) {
    event.respondWith(relayVideoRange(event, self, video[1]));
    return;
  }
  if (event.request.method !== "GET" || url.origin !== self.location.origin)
    return;
  const navigation =
    event.request.mode === "navigate" &&
    (url.pathname === "/rinowa/app/" ||
      url.pathname === "/rinowa/app/index.html" ||
      /^\/rinowa\/app\/(shell|launch)-[a-f0-9]{20}\.html$/.test(url.pathname));
  const immutableAsset = url.pathname.startsWith("/rinowa/app/assets/");
  if (!navigation && !shellFiles.has(url.pathname) && !immutableAsset) return;
  event.respondWith(
    (async () => {
      // 更新のリンクは版を名指しする。別のキャッシュを返すことはない。
      if (
        navigation &&
        /^\/rinowa\/app\/(shell|launch)-[a-f0-9]{20}\.html$/.test(url.pathname)
      ) {
        if (url.pathname === __SHELL_ENTRY__)
          return (await (await readyShell()).match(__SHELL_ENTRY__))!;
        return (await caches.match(url.pathname)) || fetch(event.request);
      }
      if (navigation) {
        const boot = await (
          await caches.open("rinowa-boot")
        ).match("/rinowa/app/");
        if (boot) return boot;
        const staged = await stagedEntry();
        if (staged) return staged;
      }
      const cached = await (
        await caches.open(shellCache)
      ).match(navigation ? __SHELL_ENTRY__ : url.pathname);
      return (
        cached ||
        (immutableAsset ? await caches.match(url.pathname) : undefined) ||
        fetch(event.request)
      );
    })(),
  );
});
self.addEventListener("message", (event) => {
  if (event.data?.type === "rinowa-video-capabilities")
    event.ports[0]?.postMessage({ videoRange: 1 });
  if (event.data?.type === "rinowa-release")
    event.waitUntil(
      readyShell().then(
        () =>
          event.ports[0]?.postMessage({
            version: __APP_VERSION__,
            revision: __SHELL_REVISION__,
            ready: true,
          }),
        () => event.ports[0]?.postMessage({ ready: false }),
      ),
    );
  if (event.data?.type === "rinowa-activate")
    event.waitUntil(self.skipWaiting());
  if (
    event.data?.type === "rinowa-prune-cache" &&
    event.data.version === __APP_VERSION__ &&
    event.source &&
    "id" in event.source
  ) {
    const sourceId = event.source.id;
    event.waitUntil(
      (async () => {
        const windows = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });
        if (
          windows.some(
            (client) =>
              new URL(client.url).pathname.startsWith("/rinowa/app/") &&
              client.id !== sourceId,
          )
        )
          return;
        await pruneShells();
      })(),
    );
  }
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL("/rinowa/app/", self.location.origin);
  if (event.notification.data?.conversationId)
    url.searchParams.set(
      "conversation",
      event.notification.data.conversationId,
    );
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clients) => {
        const client = clients.find((client) =>
          client.url.startsWith(
            new URL("/rinowa/app/", self.location.origin).href,
          ),
        ) as WindowClient | undefined;
        if (client) {
          client.postMessage({
            conversationId: event.notification.data?.conversationId,
          });
          await client.focus();
        } else await self.clients.openWindow(url.href);
      }),
  );
});
const app = initializeApp(config),
  preview = notificationPreview(app);
onBackgroundMessage(getMessaging(app), async (payload) => {
  const data = payload.data || {};
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const openApp = windows.filter((client) =>
    client.url.startsWith(new URL("/rinowa/app/", self.location.origin).href),
  );
  for (const client of openApp)
    client.postMessage({
      type: "rinowa-push",
      conversationId: data.conversationId,
    });
  if (
    openApp.some(
      (client) => (client as WindowClient).visibilityState === "visible",
    )
  )
    return;
  let body: string | null;
  try {
    body = await preview(data);
  } catch {
    const user = getAuth(app).currentUser;
    if (!user || (data.recipientId && data.recipientId !== user.uid)) return;
    const preferences = await pushSettings(user.uid).catch(() => null);
    if (preferences?.enabled === false) return;
    body =
      data.type === "call"
        ? "通話の着信です"
        : data.showBody === "0" || !preferences?.showBody
          ? "メッセージが届きました"
          : "新しいメッセージ";
  }
  if (body === null) return;
  const currentWindows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  if (
    currentWindows.some(
      (client) =>
        client.url.startsWith(
          new URL("/rinowa/app/", self.location.origin).href,
        ) && (client as WindowClient).visibilityState === "visible",
    )
  )
    return;
  // 取得や復号に失敗しても、通知を切った操作は守る。
  if (
    data.recipientId &&
    (await pushSettings(data.recipientId))?.enabled === false
  )
    return;
  await self.registration.showNotification(
    data.title || data.senderName || "Rinowa",
    {
      body,
      icon: "/rinowa/app/icon-192.png",
      tag: data.callId || data.conversationId || "rinowa",
      data: { conversationId: data.conversationId },
      ...(data.type === "call"
        ? { silent: false, requireInteraction: true }
        : {}),
    },
  );
});
