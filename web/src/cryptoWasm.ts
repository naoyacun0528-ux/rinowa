import { initAsync } from "@matrix-org/matrix-sdk-crypto-wasm";

/** 約8MBあるので、途中で切れやすい。1回の失敗で起動を諦めない。 */
async function download(url: string): Promise<ArrayBuffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new TypeError("Failed to fetch");
      return await response.arrayBuffer();
    } catch (error) {
      if (attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}

/**
 * 暗号ライブラリ（wasm、約8MB）を読み込む。
 *
 * SDK の initAsync は、種類が application/wasm の返事しか受け付けない。ところが前段のサーバーは、その種類を
 * 圧縮せずに配る（text/javascript などは圧縮する）。そこで、wasm は text/javascript として配り（圧縮されて約1/4）、
 * ここでバイト列として受け取ってから、SDK には application/wasm の返事として渡す。種類はどちらで保存されていても動く。
 *
 * 1つの画面で読み込むのは1回だけ。開き直すたびに取りに行くと、圏外でログインし直せない。
 */
export function loadCryptoWasm(url: URL | string): Promise<void> {
  loaded ??= load(url).catch((error) => {
    loaded = null;
    throw error;
  });
  return loaded;
}

let loaded: Promise<void> | null = null;

async function load(url: URL | string) {
  const reference = String(url);
  const bytes = await download(reference);
  const real = globalThis.fetch;
  // SDK が同じ宛先を取りに来たときだけ、受け取ったバイト列を返す。ほかの通信はそのまま通す。
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === reference
      ? Promise.resolve(new Response(bytes, { headers: { "Content-Type": "application/wasm" } }))
      : real(input, init)) as typeof fetch;
  try {
    await initAsync(url);
  } finally {
    globalThis.fetch = real;
  }
}
