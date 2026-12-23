import { testOutput } from "./testFiles.mjs";
import { testOutputURL } from "./testFiles.mjs";
import { browserExecutable } from "./browser.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
const base = "http://127.0.0.1:5173/app/";
const source = await (await fetch(`${base}src/firebase.ts`)).text();
const dependency = (name) =>
  source.match(new RegExp(`"([^"\\n]*${name}\\.js[^"\\n]*)"`))[1];
const deps = {
  auth: dependency("firebase_auth"),
  firestore: dependency("firebase_firestore"),
};
const browser = await chromium.launch({
  executablePath: browserExecutable(),
  headless: true,
});
async function account(destination) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.route("https://accounts.google.com/gsi/client", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.google={accounts:{oauth2:{initTokenClient(options){return{requestAccessToken(){window.authorizationCount=(window.authorizationCount||0)+1;options.callback({access_token:'synthetic-token'});}};}}}};`,
    }),
  );
  await page.route("https://www.googleapis.com/drive/v3/**", (route) => {
    if (route.request().url().includes("/about?"))
      return route.fulfill({
        json: {
          user: {
            emailAddress: "synthetic@example.test",
            permissionId: "synthetic-drive",
          },
        },
      });
    return route.fulfill({ json: { files: [] } });
  });
  await page.goto(base);
  const uid = await page.evaluate(
    async ({ deps, destination }) => {
      const { auth, db } = await import("/app/src/firebase.ts");
      const { signInWithCredential, GoogleAuthProvider } = await import(deps.auth);
      const { doc, setDoc } = await import(deps.firestore);
      const user = (await (await import('/app/tests/verifiedDevice.mjs')).whenAppVerifies(auth, signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true }))))).user;
      await setDoc(doc(db, "users", user.uid), {
        displayName: "Synthetic backup account",
        inviteCode: "SYNTHETIC",
      });
      if (destination)
        await setDoc(
          doc(db, "users", user.uid, "settings", "backup"),
          destination,
        );
      return user.uid;
    },
    { deps, destination },
  );
  await page.getByRole("dialog", { name: "Rinowaの初期設定" }).waitFor();
  await page.getByRole("button", { name: "追加せずにブラウザで使う" }).click();
  await page.getByRole("button", { name: "通知を使わずに続ける" }).click();
  // バックアップが済んでいる端末も、最後の「準備ができました」を見てから始まる。
  // バックアップの無いアカウント（destination が null）は、バックアップのページで止まる。
  if (destination)
    await page.getByRole("button", { name: "はじめる", exact: true }).click();
  return { context, page, uid };
}
try {
  await mkdir(testOutputURL(import.meta.url), { recursive: true });
  const existing = await account({
    provider: "google-drive",
    email: "android-backup@example.test",
    accountId: "synthetic-android",
  });
  await existing.page.locator(".app-shell").waitFor();
  assert.equal(
    await existing.page.evaluate(() => window.authorizationCount || 0),
    0,
  );
  assert.equal(
    await existing.page
      .getByRole("heading", { name: "バックアップ用パスワード" })
      .count(),
    0,
  );
  assert.equal(
    await existing.page.evaluate(
      async (uid) =>
        !!(await (
          await import("/app/src/automaticBackup.ts")
        ).backupSettings(uid)),
      existing.uid,
    ),
    false,
  );
  await existing.page.reload();
  await existing.page.locator(".app-shell").waitFor();
  await existing.context.close();
  console.log(
    "PASS Android shared destination skips backup only, preserves install/notification guide, does not claim local Web backup.",
  );
  const fresh = await account(null);
  await fresh.page
    .getByRole("button", { name: "Googleドライブに連携", exact: true })
    .waitFor();
  assert.equal(
    await fresh.page.getByLabel("パスワード", { exact: true }).count(),
    0,
  );
  await fresh.page.screenshot({
    path: testOutput(import.meta.url, "backup-connect.png"),
  });
  await fresh.page
    .getByRole("button", { name: "Googleドライブに連携", exact: true })
    .click();
  await fresh.page
    .getByRole("heading", { name: "バックアップ用パスワード" })
    .waitFor();
  assert.equal(
    await fresh.page.locator(".app-shell").count(),
    0,
    "A new Drive connection must not hide password setup",
  );
  await fresh.page
    .getByLabel("パスワード", { exact: true })
    .fill("BackupTest123!");
  await fresh.page.getByLabel("パスワード（確認）").fill("BackupTest123!");
  await fresh.page.getByRole("button", { name: "保存して始める" }).waitFor();
  await fresh.page.screenshot({
    path: testOutput(import.meta.url, "backup-password.png"),
  });
  await fresh.page
    .getByRole("button", { name: "今はバックアップしない" })
    .click();
  await fresh.page.getByRole("button", { name: "はじめる", exact: true }).click();
  await fresh.page.locator(".app-shell").waitFor();
  await fresh.page.reload();
  await fresh.page.locator(".app-shell").waitFor();
  assert.equal(
    await fresh.page.evaluate(
      async (uid) =>
        !!(await (
          await import("/app/src/automaticBackup.ts")
        ).backupSettings(uid)),
      fresh.uid,
    ),
    false,
  );
  console.log(
    "PASS connect-first compact UI, password second, explicit skip persists without inventing recovery proof.",
  );
  await fresh.page.evaluate(async (deps) => {
    const { auth } = await import("/app/src/firebase.ts");
    const { signOut, signInWithCredential, GoogleAuthProvider } = await import(deps.auth);
    await signOut(auth);
    await (await import('/app/tests/verifiedDevice.mjs')).whenAppVerifies(auth, signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.test`, email_verified: true }))));
  }, deps);
  await fresh.page.getByRole("dialog", { name: "Rinowaの初期設定" }).waitFor();
  assert.equal(await fresh.page.locator(".app-shell").count(), 0);
  await fresh.context.close();
  console.log("PASS backup skip is isolated to the account.");
} finally {
  await browser.close();
}
