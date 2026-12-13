import { initAsync } from "@matrix-org/matrix-sdk-crypto-wasm";

/**
 * 暗号ライブラリ（wasm、約8MB）を読み込む。
 *
 * SDK の initAsync は、種類が application/wasm の返事しか受け付けない。ところが前段のサーバーは、その種類を
 * 圧縮せずに配る（text/javascript などは圧縮する）。そこで、wasm は text/javascript として配り（圧縮されて約1/4）、
 * ここでバイト列として受け取ってから、SDK には application/wasm の返事として渡す。種類はどちらで保存されていても動く。
 */
export async function loadCryptoWasm(url: URL | string) {
  const reference = String(url);
  const bytes = await (await fetch(reference)).arrayBuffer();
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
