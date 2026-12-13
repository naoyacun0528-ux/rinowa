const magic = new Uint8Array([76, 79, 87, 65, 78, 66, 75, 1]);
async function key(
  secret: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
) {
  if (!secret) throw new Error("バックアップパスワードを入力してください");
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function sealBackup(plain: string, secret: string) {
  const bytes = new TextEncoder().encode(plain);
  if (bytes.length > 64 * 1024 * 1024 - 56) throw new Error("バックアップが大きすぎます");
  const header = new Uint8Array(40);
  header.set(magic);
  new DataView(header.buffer).setUint32(8, 600000, false);
  header.set(crypto.getRandomValues(new Uint8Array(28)), 12);
  const aes = await key(secret, header.slice(12, 28), 600000);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: header.slice(28), additionalData: header },
      aes,
      bytes,
    ),
  );
  const result = new Uint8Array(40 + encrypted.length);
  result.set(header);
  result.set(encrypted, 40);
  return result;
}
export async function openBackup(
  blob: Uint8Array<ArrayBuffer>,
  secret: string,
) {
  try {
    if (blob.length < 56 || blob.length > 64 * 1024 * 1024 || !magic.every((b, i) => blob[i] === b))
      throw new Error();
    const iterations = new DataView(blob.buffer, blob.byteOffset).getUint32(
      8,
      false,
    );
    if (iterations < 100000 || iterations > 10000000) throw new Error();
    const aes = await key(secret, blob.slice(12, 28), iterations);
    // 正式な40バイト形式を先に開き、旧Web版の44バイト形式も認証成功時だけ受け入れる。
    for (const size of [40, 44]) {
      if (blob.length < size + 16) continue;
      try {
        const plain = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: blob.slice(28, size),
            additionalData: blob.slice(0, size),
          },
          aes,
          blob.slice(size),
        );
        return new TextDecoder("utf-8", { fatal: true }).decode(plain);
      } catch {
        /* 別の旧形式も試す。いずれもAEAD認証を省略しない。 */
      }
    }
    throw new Error();
  } catch {
    throw new Error("バックアップパスワードが違うか、ファイルが壊れています");
  }
}
