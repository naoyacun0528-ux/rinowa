// Android TinkのAES-GCM-HKDF-STREAMINGと同じ形式をブラウザ標準APIで扱う。
// https://developers.google.com/tink/streaming-aead/aes_gcm_hkdf_streaming
const segmentSize = 1 << 20;
const aad = new TextEncoder().encode("rinowa-media-v1");
export const base64 = (bytes: Uint8Array) => {
  let value = "";
  for (let i = 0; i < bytes.length; i += 8192)
    value += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(value);
};
export const unbase64 = (value: string) =>
  Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
export const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");

async function derivedKey(
  key: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
) {
  if (key.length !== 32) throw new Error("写真の鍵が壊れています");
  const material = await crypto.subtle.importKey("raw", key, "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: aad },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
function nonce(prefix: Uint8Array, index: number, last: boolean) {
  const iv = new Uint8Array(12);
  iv.set(prefix);
  new DataView(iv.buffer).setUint32(7, index, false);
  iv[11] = last ? 1 : 0;
  return iv;
}
/** Android Tinkと同じ形式。全セグメントを配列に溜めず、出力を一度だけ確保する。 */
export async function sealMedia(
  plain: Uint8Array<ArrayBuffer>,
  key: Uint8Array<ArrayBuffer>,
) {
  const header = new Uint8Array(40);
  header[0] = 40;
  header.set(crypto.getRandomValues(new Uint8Array(39)), 1);
  const aes = await derivedKey(key, header.subarray(1, 33));
  const segments = Math.max(
    1,
    Math.ceil((plain.length + 40) / (segmentSize - 16)),
  );
  const output = new Uint8Array(plain.length + 40 + segments * 16);
  output.set(header);
  let offset = 0,
    cursor = 40,
    index = 0;
  do {
    const end = Math.min(
      plain.length,
      offset + segmentSize - 16 - (index === 0 ? 40 : 0),
    );
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: nonce(header.subarray(33), index, end === plain.length),
        },
        aes,
        plain.subarray(offset, end),
      ),
    );
    output.set(sealed, cursor);
    cursor += sealed.length;
    offset = end;
    index++;
  } while (offset < plain.length);
  return output;
}
export async function openMedia(
  sealed: Uint8Array<ArrayBuffer>,
  key: Uint8Array<ArrayBuffer>,
) {
  if (sealed.length < 56 || sealed[0] !== 40)
    throw new Error("写真・動画の形式が違います");
  const segments = Math.ceil(sealed.length / segmentSize);
  if (
    segments > 1 &&
    sealed.length % segmentSize > 0 &&
    sealed.length % segmentSize <= 16
  )
    throw new Error("写真・動画が途中で切れています");
  const aes = await derivedKey(key, sealed.subarray(1, 33));
  const output = new Uint8Array(sealed.length - 40 - segments * 16);
  let offset = 40,
    cursor = 0,
    index = 0;
  try {
    while (offset < sealed.length) {
      const end = Math.min(
        sealed.length,
        offset + segmentSize - (index === 0 ? 40 : 0),
      );
      if (end - offset < 16) throw new Error("写真・動画が途中で切れています");
      const plain = new Uint8Array(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: nonce(sealed.subarray(33, 40), index, end === sealed.length),
          },
          aes,
          sealed.subarray(offset, end),
        ),
      );
      try {
        output.set(plain, cursor);
        cursor += plain.length;
      } finally {
        plain.fill(0);
      }
      offset = end;
      index++;
    }
    return output;
  } catch (error) {
    // 後半の認証失敗でも、それまで復号した本文を呼び出し元へ渡さない。
    output.fill(0);
    throw error;
  }
}
/** 既存の Tink 形式を途中から読む。区切りごとに、渡す前に改ざんがないか確かめる。 */
export async function mediaRangeReader(
  header: Uint8Array<ArrayBuffer>,
  sealedSize: number,
  key: Uint8Array<ArrayBuffer>,
  fetchRange: (
    start: number,
    end: number,
    signal: AbortSignal,
  ) => Promise<Uint8Array<ArrayBuffer>>,
) {
  if (
    header.length !== 40 ||
    header[0] !== 40 ||
    !Number.isSafeInteger(sealedSize) ||
    sealedSize < 56 ||
    sealedSize > 1100 * 1024 * 1024
  )
    throw Error("動画の形式が違います");
  const segments = Math.ceil(sealedSize / segmentSize),
    lastBytes = sealedSize - (segments - 1) * segmentSize;
  if (segments > 1 && lastBytes <= 16) throw Error("動画が途中で切れています");
  const length = sealedSize - 40 - segments * 16;
  const aes = await derivedKey(key, header.subarray(1, 33));
  const cached = new Map<number, Uint8Array<ArrayBuffer>>();
  return {
    length,
    clear() {
      cached.clear();
    },
    async *read(start: number, end: number, signal: AbortSignal) {
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        end >= length
      )
        throw Error("Invalid video range");
      let position = start;
      while (position <= end) {
        signal.throwIfAborted();
        const index =
          position < segmentSize - 56
            ? 0
            : 1 +
              Math.floor((position - (segmentSize - 56)) / (segmentSize - 16));
        const offset = index === 0 ? 40 : index * segmentSize;
        const last = Math.min(sealedSize, (index + 1) * segmentSize) - 1;
        let cipher = cached.get(index);
        if (!cipher) {
          cipher = await fetchRange(offset, last, signal);
          if (cipher.length !== last - offset + 1)
            throw Error("動画が途中で切れています");
          cached.set(index, cipher);
          while (cached.size > 8) cached.delete(cached.keys().next().value!);
        } else {
          cached.delete(index);
          cached.set(index, cipher);
        }
        const plain = new Uint8Array(
          await crypto.subtle.decrypt(
            {
              name: "AES-GCM",
              iv: nonce(header.subarray(33), index, index === segments - 1),
            },
            aes,
            cipher,
          ),
        );
        signal.throwIfAborted();
        const plainStart = index === 0 ? 0 : index * (segmentSize - 16) - 40;
        const until = Math.min(end + 1, plainStart + plain.length);
        if (until <= position) throw Error("動画が途中で切れています");
        yield plain.slice(position - plainStart, until - plainStart);
        position = until;
      }
    },
  };
}
