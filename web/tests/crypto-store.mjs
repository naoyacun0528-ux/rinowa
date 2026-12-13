import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { browserExecutable } from "./browser.mjs";

const browser = await chromium.launch({
  executablePath: browserExecutable(),
  headless: true,
});
const context = await browser.newContext();
try {
  const page = await context.newPage();
  await page.route("**/src/main.tsx", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  await page.goto("http://127.0.0.1:5173/rinowa/app/");
  const result = await page.evaluate(async () => {
    const { WebCrypto } = await import("/rinowa/app/src/crypto.ts");
    const uid = "synthetic-store-encrypted";
    const first = await WebCrypto.open(uid),
      before = first.fingerprint();
    await first.close();
    localStorage.clear();
    const second = await WebCrypto.open(uid),
      after = second.fingerprint();
    await second.close();
    const request = indexedDB.open("rinowa-crypto-protection", 1);
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise((resolve, reject) => {
      const r = db.transaction("settings").objectStore("settings").get(uid);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    let extractable = true;
    try {
      await crypto.subtle.exportKey("raw", record.key);
    } catch {
      extractable = false;
    }
    const modified = {
      ...record,
      sealed: new Uint8Array(record.sealed).map((n) => n ^ 1).buffer,
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction("settings", "readwrite");
      tx.objectStore("settings").put(modified, uid);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    let rejected = false;
    try {
      const broken = await WebCrypto.open(uid);
      await broken.close();
    } catch {
      rejected = true;
    }
    db.close();
    return { before, after, mode: record.mode, extractable, rejected };
  });
  assert.deepEqual(
    result.before,
    result.after,
    "reopening and localStorage loss preserve the device and identity",
  );
  assert.equal(result.mode, "encrypted");
  assert.equal(result.extractable, false);
  assert.equal(
    result.rejected,
    true,
    "corrupt wrapping is never replaced by new keys",
  );
  const legacy = await page.evaluate(async () => {
    const source = await (await fetch("/rinowa/app/src/crypto.ts")).text();
    const sdk = await import(
      source.match(/from\s+"([^"]*matrix-sdk-crypto-wasm[^"]*)"/)[1]
    );
    const { durableCryptoDevice } =
      await import("/rinowa/app/src/cryptoDevice.ts");
    const uid = "synthetic-store-legacy",
      device = await durableCryptoDevice(uid);
    const old = await sdk.OlmMachine.initialize(
      new sdk.UserId(`@${uid}:lowan.local`),
      new sdk.DeviceId(device),
      `rinowa-web-crypto-${uid}`,
    );
    const before = old.identityKeys.ed25519.toBase64();
    old.close();
    const { WebCrypto } = await import("/rinowa/app/src/crypto.ts");
    const current = await WebCrypto.open(uid),
      after = current.fingerprint().key;
    await current.close();
    return { before, after };
  });
  assert.equal(
    legacy.before,
    legacy.after,
    "old store and identity remain usable",
  );
  await page.evaluate(() =>
    Object.defineProperty(navigator, "locks", {
      value: undefined,
      configurable: true,
    }),
  );
  const unsupported = await page.evaluate(async () => {
    const { acquireCryptoStore } =
      await import("/rinowa/app/src/cryptoDevice.ts");
    try {
      await acquireCryptoStore("synthetic-unsupported");
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(unsupported, true, "no unsafe concurrent-store fallback");
  console.log(
    "PASS encrypted SDK store, durable identity, non-extractable wrapping, tamper rejection, legacy preservation and missing-lock rejection",
  );
} finally {
  await context.close();
  await browser.close();
}
