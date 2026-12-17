import { onAuthStateChanged } from "firebase/auth";
import { auth } from "./firebase";
import { assertActiveOwner } from "./accountStorage";
import { appCheckHeaders } from "./attestation";
import { mediaRangeReader, unbase64 } from "./media";

type Session = {
  uid: string;
  reader: Awaited<ReturnType<typeof mediaRangeReader>>;
  close: () => void;
  requests: Set<AbortController>;
};
const sessions = new Map<string, Session>();

// AbortSignal.anyが無いブラウザでも、通話終了や画面移動で取得を止める。
function combinedAbort(signals: AbortSignal[]) {
  const controller = new AbortController();
  const listeners = signals.map((signal) => {
    const stop = () => controller.abort(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    return { signal, stop };
  });
  return {
    signal: controller.signal,
    dispose: () =>
      listeners.forEach(({ signal, stop }) =>
        signal.removeEventListener("abort", stop),
      ),
  };
}
export function videoByteRange(value: string, size: number) {
  if (!value) return { start: 0, end: size - 1, status: 200 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) throw Error("range");
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end =
    match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start > end ||
    start >= size ||
    (!match[1] && Number(match[2]) <= 0)
  )
    throw Error("range");
  return { start, end, status: 206 };
}
function check(session: Session) {
  assertActiveOwner(session.uid);
  if (auth.currentUser?.uid !== session.uid)
    throw Error("ログイン状態が変わりました");
}
if (typeof navigator !== "undefined" && "serviceWorker" in navigator)
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (
      event.data?.type !== "rinowa-video-range" ||
      !(event.source instanceof ServiceWorker) ||
      new URL(event.source.scriptURL).origin !== location.origin
    )
      return;
    const port = event.ports[0];
    if (!port) return;
    const session = sessions.get(event.data.ticket);
    if (!session) {
      port.postMessage({ type: "headers", status: 404 });
      port.close();
      return;
    }
    const abort = new AbortController();
    session.requests.add(abort);
    let iterator: AsyncGenerator<Uint8Array<ArrayBuffer>> | undefined,
      pending = false;
    const close = () => {
      abort.abort();
      session.requests.delete(abort);
      port.close();
      void iterator?.return(undefined);
    };
    try {
      check(session);
      const { start, end, status } = videoByteRange(
        event.data.range || "",
        session.reader.length,
      );
      iterator = session.reader.read(start, end, abort.signal);
      port.onmessage = async (message) => {
        if (message.data?.type === "cancel") {
          close();
          return;
        }
        if (message.data?.type !== "pull" || pending) return;
        pending = true;
        try {
          check(session);
          const next = await iterator!.next();
          check(session);
          if (next.done) {
            port.postMessage({ type: "end" });
            close();
          } else
            port.postMessage({ type: "chunk", bytes: next.value.buffer }, [
              next.value.buffer,
            ]);
        } catch {
          port.postMessage({ type: "error" });
          close();
        } finally {
          pending = false;
        }
      };
      const headers: Record<string, string> = {
        "Content-Type": "video/mp4",
        "Accept-Ranges": "bytes",
        "Content-Length": String(end - start + 1),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      };
      if (status === 206)
        headers["Content-Range"] =
          `bytes ${start}-${end}/${session.reader.length}`;
      port.postMessage({ type: "headers", status, headers });
    } catch {
      port.postMessage({
        type: "headers",
        status: 416,
        headers: {
          "Content-Range": `bytes */${session.reader.length}`,
          "Cache-Control": "no-store",
        },
      });
      close();
    }
  });
if (typeof window !== "undefined") {
  window.addEventListener("rinowa-account-retired", () => {
    for (const session of [...sessions.values()]) session.close();
  });
  onAuthStateChanged(auth, (user) => {
    for (const session of [...sessions.values()])
      if (user?.uid !== session.uid) session.close();
  });
}
async function supportsStreaming(worker: ServiceWorker) {
  return new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(false);
    }, 1500);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data?.videoRange === 1);
    };
    try {
      worker.postMessage({ type: "rinowa-video-capabilities" }, [
        channel.port2,
      ]);
    } catch {
      clearTimeout(timer);
      channel.port1.close();
      channel.port2.close();
      resolve(false);
    }
  });
}
/** 鍵とトークンはページに置く。worker は、確かめた平文を自分のページへ渡すだけ。 */
export async function openVideoStream(
  id: string,
  key: string,
  signal?: AbortSignal,
) {
  const worker = navigator.serviceWorker?.controller;
  if (!worker || !(await supportsStreaming(worker))) return null;
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("動画の識別子が違います");
  const uid = auth.currentUser?.uid;
  if (!uid) throw Error("ログインしてください");
  assertActiveOwner(uid);
  const opening = new AbortController();
  const lifetimeLink = combinedAbort(
    signal ? [signal, opening.signal] : [opening.signal],
  );
  const lifetime = lifetimeLink.signal;
  async function fetchRange(start: number, end: number, signal: AbortSignal) {
    assertActiveOwner(uid!);
    const user = auth.currentUser;
    if (!user || user.uid !== uid) throw Error("ログイン状態が変わりました");
    const headers = {
      ...(await appCheckHeaders()),
      Authorization: `Bearer ${await user.getIdToken()}`,
      Range: `bytes=${start}-${end}`,
    };
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 16000);
    const request = combinedAbort([signal, lifetime, timeout.signal]);
    try {
      const response = await fetch(`/api/media_get.php?id=${id}&class=perm`, {
        headers,
        signal: request.signal,
        cache: "no-store",
      });
      if (response.status !== 206)
        throw Error(`動画を取得できません (${response.status})`);
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
        response.headers.get("Content-Range") || "",
      );
      if (!range || Number(range[1]) !== start || Number(range[2]) !== end)
        throw Error("動画の範囲が一致しません");
      const total = Number(range[3]);
      // 上限つきの区切りを一つだけ読む。Range を無視するサーバーは断る。
      const reader = response.body?.getReader();
      if (!reader) throw Error("動画を取得できません");
      const bytes = new Uint8Array(end - start + 1);
      let offset = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          if (offset + part.value.length > bytes.length)
            throw Error("動画の範囲が一致しません");
          bytes.set(part.value, offset);
          offset += part.value.length;
        }
      } finally {
        await reader.cancel();
      }
      if (offset !== bytes.length || auth.currentUser?.uid !== uid)
        throw Error("動画が途中で切れています");
      assertActiveOwner(uid!);
      return { bytes, total };
    } finally {
      clearTimeout(timer);
      request.dispose();
    }
  }
  try {
    const header = await fetchRange(0, 39, lifetime);
    const reader = await mediaRangeReader(
      header.bytes,
      header.total,
      unbase64(key),
      async (start, end, signal) => {
        const part = await fetchRange(start, end, signal);
        if (part.total !== header.total)
          throw Error("動画の長さが変わりました");
        return part.bytes;
      },
    );
    const ticket = [...crypto.getRandomValues(new Uint8Array(16))]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("");
    lifetime.throwIfAborted();
    const session: Session = {
      uid,
      reader,
      requests: new Set(),
      close() {
        sessions.delete(ticket);
        opening.abort();
        lifetimeLink.dispose();
        for (const abort of session.requests) abort.abort();
        session.requests.clear();
        reader.clear();
      },
    };
    sessions.set(ticket, session);
    return {
      url: `${import.meta.env.BASE_URL}_media/${ticket}.mp4`,
      close: session.close,
    };
  } catch (error) {
    opening.abort();
    lifetimeLink.dispose();
    throw error;
  }
}
