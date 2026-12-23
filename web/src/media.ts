import { appCheckHeaders } from "./attestation";
import { auth } from "./firebase";
import { readMediaCache, saveMediaCache } from "./mediaCache";
import { assertActiveOwner } from "./accountStorage";

import { base64, unbase64, digest, sealMedia, openMedia } from "./mediaCipher";
export {
  base64,
  unbase64,
  digest,
  sealMedia,
  openMedia,
  mediaRangeReader,
} from "./mediaCipher";

async function authorization() {
  if (!auth.currentUser) throw new Error("ログインしてください");
  return {
    ...(await appCheckHeaders()),
    Authorization: `Bearer ${await auth.currentUser.getIdToken()}`,
  };
}
export async function uploadMedia(
  plain: Uint8Array<ArrayBuffer>,
  storage: "perm" | "orig" = "perm",
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
  conversation?: string,
) {
  signal?.throwIfAborted();
  if (!conversation || !/^[A-Za-z0-9_-]{1,128}$/.test(conversation))
    throw new Error("送信先の会話を確認できません");
  const key = crypto.getRandomValues(new Uint8Array(32));
  const sealed = await sealMedia(plain, key),
    id = await digest(sealed);
  const chunkSize = 4 << 20;
  let failures = 0;
  for (let offset = 0; offset < sealed.length; ) {
    const end = Math.min(sealed.length, offset + chunkSize);
    let response: Response | undefined;
    try {
      response = await fetch(
        `/api/media.php?id=${id}&class=${storage}&offset=${offset}${end === sealed.length ? "&final=1" : ""}`,
        {
          method: "POST",
          headers: {
            ...(await authorization()),
            ...(conversation ? { "X-Rinowa-Conversation": conversation } : {}),
            "Content-Type": "application/octet-stream",
          },
          body: sealed.subarray(offset, end),
          signal,
        },
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (failures >= 5) throw error;
    }
    if (response?.ok) {
      failures = 0;
      offset = end;
      onProgress?.(Math.round((offset / sealed.length) * 100));
      continue;
    }
    // 届いていたのに返事だけ失われた分は、サーバーが持っている所まで飛ばして続ける。
    const expected = response?.status === 409 ? (await response.json().catch(() => null))?.expected : undefined;
    if (Number.isSafeInteger(expected) && expected > offset && expected < sealed.length) {
      offset = expected;
      continue;
    }
    const temporary = !response || response.status >= 500 || response.status === 408 || response.status === 429;
    if (!temporary || failures >= 5)
      throw new Error(`写真・動画の送信に失敗しました (${response?.status ?? "通信"})`);
    // 数百MBの動画を、一度の途切れで最初からやり直させない。
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** failures++));
    signal?.throwIfAborted();
  }
  return { id, k: base64(key), n: plain.length, sn: sealed.length };
}
/**
 * 取り消したメッセージの写真・動画を、サーバーからも消す。消せるのは上げた本人だけ（サーバーが見る）。
 * 残っていると、封筒を先に受け取っていた相手は、取り消したあとでも開けてしまう。
 */
export async function deleteMedia(content: { id?: string; oid?: string } | undefined) {
  const ids = [content?.id, content?.oid].filter((id): id is string => /^[a-f0-9]{64}$/.test(id || ""));
  for (const id of new Set(ids))
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`/api/media_delete.php?id=${id}&class=both`, {
        method: "POST",
        headers: await authorization(),
        signal: AbortSignal.timeout(20000),
      }).catch(() => null);
      if (response?.ok) break;
      if (attempt >= 3) throw new Error("メッセージは取り消しましたが、写真・動画をサーバーから消せませんでした");
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
}
const fetchingMedia = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
export async function fetchMedia(
  id: string,
  key: string,
  storage: "perm" | "orig" = "perm",
) {
  if (!/^[a-f0-9]{64}$/.test(id))
    throw new Error("写真・動画の識別子が違います");
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("ログインしてください");
  assertActiveOwner(uid);
  const requestKey = JSON.stringify([uid, storage, id]);
  let pending = fetchingMedia.get(requestKey);
  if (!pending) {
    pending = (async () => {
      const cached = await readMediaCache(uid, id, storage).catch(() => null);
      if (cached && (await digest(cached)) === id) return cached;
      assertActiveOwner(uid);
      if (auth.currentUser?.uid !== uid)
        throw new Error("ログイン状態が変わりました");
      const response = await fetch(`/api/media_get.php?id=${id}&class=${storage}`, {
        headers: await authorization(),
      });
      if (!response.ok)
        throw new Error(`写真・動画を取得できません (${response.status})`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if ((await digest(bytes)) !== id)
        throw new Error("写真・動画の内容が一致しません");
      if (auth.currentUser?.uid === uid)
        await saveMediaCache(uid, id, storage, bytes).catch(() => {});
      return bytes;
    })();
    fetchingMedia.set(requestKey, pending);
    void pending
      .finally(() => {
        if (fetchingMedia.get(requestKey) === pending)
          fetchingMedia.delete(requestKey);
      })
      .catch(() => {});
  }
  const bytes = await pending;
  if (auth.currentUser?.uid !== uid)
    throw new Error("ログイン状態が変わりました");
  assertActiveOwner(uid);
  return openMedia(bytes, unbase64(key));
}

export async function imageBytes(
  file: Blob,
  max = 2048,
  quality = 0.88,
  maxBytes = 600 * 1024,
  floorQuality = 0.55,
  transparent = false,
) {
  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
  });
  const ratio = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const context = canvas.getContext("2d")!;
  if (!transparent) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // Canvas を通すと元の EXIF は消える。WebP を作れないブラウザでは JPEG にする。
  let blob: Blob;
  for (;;) {
    blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("画像を変換できません")),
        "image/webp",
        quality,
      ),
    );
    if (blob.type !== "image/webp" && !transparent)
      blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (blob) =>
            blob ? resolve(blob) : reject(new Error("画像を変換できません")),
          "image/jpeg",
          quality,
        ),
      );
    if (blob.size <= maxBytes) break;
    if (quality > floorQuality) {
      quality = Math.max(floorQuality, quality - 0.08);
      continue;
    }
    // 細かい写真は、画質を最低まで下げても上限を超えることがある。
    const scale = Math.min(0.9, Math.sqrt(maxBytes / blob.size) * 0.95);
    const resized = document.createElement("canvas");
    resized.width = Math.max(1, Math.floor(canvas.width * scale));
    resized.height = Math.max(1, Math.floor(canvas.height * scale));
    resized
      .getContext("2d")!
      .drawImage(canvas, 0, 0, resized.width, resized.height);
    canvas.width = resized.width;
    canvas.height = resized.height;
    context.drawImage(resized, 0, 0);
  }
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    w: canvas.width,
    h: canvas.height,
  };
}

export function imageMime(bytes: Uint8Array) {
  return bytes[0] === 0x89
    ? "image/png"
    : bytes[0] === 0x52 && bytes[1] === 0x49
      ? "image/webp"
      : "image/jpeg";
}

export async function videoMetadata(file: Blob) {
  const url = URL.createObjectURL(file),
    video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("動画を読み込めません")),
        15000,
      );
      video.onloadeddata = () => {
        clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("この動画形式は再生できません"));
      };
      video.src = url;
    });
    if (video.duration > 0.3)
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("動画のサムネイルを作成できません")),
          10000,
        );
        video.onseeked = () => {
          clearTimeout(timeout);
          resolve();
        };
        video.currentTime = 0.3;
      });
    const canvas = document.createElement("canvas"),
      ratio = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * ratio));
    canvas.height = Math.max(1, Math.round(video.videoHeight * ratio));
    canvas
      .getContext("2d")!
      .drawImage(video, 0, 0, canvas.width, canvas.height);
    const poster = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob
            ? resolve(blob)
            : reject(new Error("動画のサムネイルを作成できません")),
        "image/jpeg",
        0.86,
      ),
    );
    const thumbnail = await imageBytes(poster, 640, 0.84, 24 * 1024, 0.65);
    const th = base64(thumbnail.bytes);
    return {
      w: video.videoWidth,
      h: video.videoHeight,
      ms: Number.isFinite(video.duration)
        ? Math.round(video.duration * 1000)
        : 0,
      th,
    };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
