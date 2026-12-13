import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { browserExecutable } from "./browser.mjs";

const browser = await chromium.launch({
  executablePath: browserExecutable(),
  headless: true,
});
try {
  const context = await browser.newContext();
  async function fixture() {
    const page = await context.newPage();
    await page.route("**/src/main.tsx", (route) =>
      route.fulfill({ contentType: "text/javascript", body: "" }),
    );
    await page.goto("http://127.0.0.1:5173/rinowa/app/");
    return page;
  }
  const page = await fixture();
  const result = await page.evaluate(async () => {
    const { openDatabase, databaseTransaction, readRecord, serialQueue } =
      await import("/rinowa/app/src/indexedDb.ts");
    const db = await openDatabase("synthetic-transaction", 1, ["records"]);
    let aborted = false,
      threw = false;
    try {
      await databaseTransaction(db, "records", "readwrite", (tx, result) => {
        const request = tx
          .objectStore("records")
          .put("synthetic", "rolled-back");
        request.onsuccess = () => {
          result("premature-success");
          tx.abort();
        };
      });
    } catch {
      aborted = true;
    }
    try {
      await databaseTransaction(db, "records", "readwrite", (tx) => {
        tx.objectStore("records").put("synthetic", "thrown");
        throw new Error("synthetic failure");
      });
    } catch {
      threw = true;
    }
    const absent = [
      await readRecord(db, "records", "rolled-back"),
      await readRecord(db, "records", "thrown"),
    ];
    const committed = await databaseTransaction(
      db,
      "records",
      "readwrite",
      (tx, result) => {
        const request = tx.objectStore("records").put("committed", "saved");
        request.onsuccess = () => result("committed");
      },
    );
    const upgraded = await openDatabase("synthetic-transaction", 2, [
      "records",
      "new-store",
    ]);
    const saved = await readRecord(upgraded, "records", "saved");
    upgraded.close();
    const blocked = await new Promise((resolve) => {
      const request = indexedDB.open("synthetic-blocked", 1);
      request.onsuccess = () => resolve(request.result);
    });
    let blockedRejected = false;
    try {
      await openDatabase("synthetic-blocked", 2, ["records"]);
    } catch {
      blockedRejected = true;
    }
    blocked.close();
    // 失敗したopenが後で開いた接続を残していたら、この更新はblockedになる。
    const reopened = await openDatabase("synthetic-blocked", 3, ["records"]);
    reopened.close();
    const serialize = serialQueue(),
      order = [];
    const a = serialize("fixture", async () => {
      order.push(1);
      throw new Error("synthetic failure");
    });
    const b = serialize("fixture", async () => {
      order.push(2);
      return 2;
    });
    const queued = await Promise.allSettled([a, b]);
    return {
      aborted,
      threw,
      absent: absent.map((value) => value === undefined),
      committed,
      saved,
      blockedRejected,
      order,
      queued: queued.map((value) => value.status),
    };
  });
  assert.deepEqual(result, {
    aborted: true,
    threw: true,
    absent: [true, true],
    committed: "committed",
    saved: "committed",
    blockedRejected: true,
    order: [1, 2],
    queued: ["rejected", "fulfilled"],
  });
  console.log(
    "PASS transaction rollback after request success, thrown setup, durable commit, upgrade closure, blocked-open cleanup and queue recovery",
  );

  const second = await fixture();
  await Promise.all(
    [page, second].map((target, tab) =>
      target.evaluate(async (tab) => {
        const { saveArchive } = await import("/rinowa/app/src/localArchive.ts");
        await Promise.all(
          Array.from({ length: 12 }, (_, index) =>
            saveArchive("synthetic-archive", [
              {
                c: `room-${tab}`,
                m: `message-${index}`,
                s: "synthetic",
                t: index,
                e: '{"t":"text","b":"Synthetic fixture"}',
              },
            ]),
          ),
        );
      }, tab),
    ),
  );
  const archive = await page.evaluate(async () => {
    const { loadArchive, saveArchive } =
      await import("/rinowa/app/src/localArchive.ts");
    await saveArchive("synthetic-archive", [
      { c: "room:part", m: "message", s: "synthetic", t: 1, e: "{}" },
      { c: "room", m: "part:message", s: "synthetic", t: 2, e: "{}" },
    ]);
    const before = await loadArchive("synthetic-archive");
    let rejected = false;
    try {
      await saveArchive("synthetic-archive", [
        { c: "bad", m: "bad", s: "synthetic", t: NaN, e: "{}" },
      ]);
    } catch {
      rejected = true;
    }
    return {
      count: before.length,
      after: (await loadArchive("synthetic-archive")).length,
      rejected,
      unique: new Set(before.map((row) => JSON.stringify([row.c, row.m]))).size,
    };
  });
  assert.deepEqual(archive, {
    count: 26,
    after: 26,
    rejected: true,
    unique: 26,
  });
  console.log(
    "PASS 24 concurrent restores across two tabs preserve all history; composite IDs cannot collide; invalid archive makes no partial writes",
  );
  await context.close();
} finally {
  await browser.close();
}
