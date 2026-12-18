import { durableCryptoDevice, acquireCryptoStore } from "./cryptoDevice";
import { cryptoStoreKey } from "./cryptoStoreProtection";
import { checkActiveOwner, assertActiveOwner } from "./accountStorage";
import {
  CollectStrategy,
  DecryptionSettings,
  DeviceId,
  DeviceLists,
  EncryptionAlgorithm,
  EncryptionSettings,
  OlmMachine,
  RequestType,
  RoomId,
  TrustRequirement,
  UserId,
  HistoryVisibility,
  LocalTrust,
  DecryptionErrorCode,
  MegolmDecryptionError,
  DecryptedToDeviceEvent,
  ShieldStateCode,
  StoreHandle,
} from "@matrix-org/matrix-sdk-crypto-wasm";
import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  getDocsFromCache,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  addDoc,
  onSnapshot,
  where,
  writeBatch,
} from "firebase/firestore";
import { auth, db } from "./firebase";
import { loadCryptoWasm } from "./cryptoWasm";
import {
  HISTORY_EVENT,
  HISTORY_KIND,
  HISTORY_CHUNK,
  HISTORY_LIMIT,
  HistoryParts,
} from "./historySync";
import { pushSettings, savePushKeys } from "./pushStorage";
import {
  checkDeviceStatus,
  eraseAccountDevices,
  listDevices,
  requestDeviceCode,
  revokeDevice,
  unregisterPushDevice,
  verifyDeviceCode,
} from "./deviceVerification";
import {
  deleteDeviceSecret,
  loadDeviceSecret,
  saveDeviceSecret,
} from "./deviceSecretStore";

const matrixUser = (uid: string) => `@${uid}:lowan.local`;
const matrixRoom = (id: string) => `!${id}:lowan.local`;
const firebaseUser = (id: string) => id.match(/^@([^:]+):lowan\.local$/)?.[1];
const keyId = (id: string) => id.replaceAll("/", "~");
const originalKeyId = (id: string) => id.replaceAll("~", "/");
const settings = () => new DecryptionSettings(TrustRequirement.Untrusted);

type Outgoing = {
  id: string;
  type: RequestType;
  body: string;
  event_type?: string;
};
export type Decrypted = {
  plaintext: string | null;
  problem?: "missing-key" | "invalid-message";
};

export class WebCrypto {
  private queue: Promise<unknown> = Promise.resolve();
  private transportQueue: Promise<unknown> = Promise.resolve();
  private transport<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.transportQueue.then(operation);
    this.transportQueue = next.catch(() => {});
    return next;
  }
  private closed = false;
  private closing?: Promise<void>;
  private historyRequest = "";
  private historyParts = new HistoryParts();
  private historyStops: (() => void)[] = [];
  private historySent = new Map<string, string>();
  private historyAskedAt = 0;
  private historyKey(name: string) {
    return `rinowa-history-${name}:${this.uid}:${this.device}`;
  }
  /** どの端末のどの依頼に答えたか。読み込み直すたびに全部の鍵を送り直さないように残す。 */
  private loadHistorySent() {
    try {
      this.historySent = new Map(
        Object.entries(JSON.parse(localStorage.getItem(this.historyKey("sent")) || "{}")),
      );
    } catch {
      this.historySent = new Map();
    }
  }
  /** 読めないメッセージがあるときに呼ぶ。依頼は1分に1回まで。 */
  requestMissingKeys() {
    if (this.closed || Date.now() - this.historyAskedAt < 60000) return;
    void this.requestHistorySync().catch(() => {
      this.historyAskedAt = 0;
    });
  }
  /** 同じアカウントのスマホに、アプリを開いていなくても鍵を渡してもらう。 */
  private async wakePhones() {
    if (import.meta.env.VITE_FIREBASE_EMULATOR === "1" || !auth.currentUser) return;
    await fetch("/api/history-wake.php", {
      method: "POST",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${await auth.currentUser.getIdToken()}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
  }
  private historySyncQueue: Promise<unknown> = Promise.resolve();
  // この端末がメールのコードで確認済みか。確認済みの端末だけが暗号鍵を公開でき、履歴を同期できる。
  trustState: "checking" | "trusted" | "needed" | "failed" = "checking";
  private identityCurve() {
    return this.machine.identityKeys.curve25519.toBase64();
  }
  private identityEd25519() {
    return this.machine.identityKeys.ed25519.toBase64();
  }
  private signedInUser() {
    const user = auth.currentUser;
    if (!user || user.uid !== this.uid)
      throw new Error("ログインし直してください");
    return user;
  }
  private trustCacheKey() {
    return `rinowa-device-trusted:${this.uid}:${this.device}:${this.identityCurve()}`;
  }
  private rememberTrust() {
    try {
      localStorage.setItem(this.trustCacheKey(), "1");
    } catch {
      /* 記録できなければ、次の起動でサーバーに確かめ直す。 */
    }
  }
  /**
   * 確認済みかをサーバーに聞く。確認済みと分かった端末は、次の起動からは聞かない。
   * このアカウントで最初の端末は、守る相手がいないので、サーバーがその場で確認済みにする。
   */
  async ensureTrusted() {
    if (this.trustState === "trusted") return;
    try {
      if (localStorage.getItem(this.trustCacheKey()) === "1") {
        this.trustState = "trusted";
        // 起動を待たせずに、一覧に出す名前だけをサーバーへ伝える。取り消しは watchRevocation が見る。
        void checkDeviceStatus(this.signedInUser(), this.device, this.identityCurve(), this.identityEd25519()).catch(() => {});
        return;
      }
    } catch {
      /* 記録が読めなければ、サーバーに聞く。 */
    }
    this.trustState = "checking";
    try {
      const result = await checkDeviceStatus(
        this.signedInUser(),
        this.device,
        this.identityCurve(),
        this.identityEd25519(),
      );
      this.trustState = result.verified ? "trusted" : "needed";
      if (result.verified && result.secret) {
        await saveDeviceSecret(this.uid, this.device, this.identityCurve(), result.secret);
      }
    } catch {
      this.trustState = "failed";
    }
    if (this.trustState === "trusted") this.rememberTrust();
  }
  /**
   * 別の端末からこの端末が取り消されたら知らせる。確認済みの記録を忘れ、次の起動でメールの確認に戻す。
   * 記録はサーバーしか書けないので、失効の印が付いたことは信用してよい。
   */
  watchRevocation(onRevoked: () => void) {
    return onSnapshot(
      doc(db, "users", this.uid, "trustedDevices", this.device),
      // 保存分から届いた状態が、サーバーの確かな状態に変わった知らせも受ける。
      { includeMetadataChanges: true },
      (snapshot) => {
        // ブラウザに残っていた古い「取り消し済み」は、いまの状態とは限らない。確認し直したあとでも
        // 最初にそれが届き、再読み込み → また古い保存分、を止まらなく繰り返していた。
        // 判断するのは、サーバーが確かめた状態だけ。
        if (snapshot.metadata.fromCache) return;
        if (snapshot.data()?.revoked !== true) return;
        this.trustState = "needed";
        try {
          localStorage.removeItem(this.trustCacheKey());
        } catch {
          /* 消せなくても、サーバーが断るので鍵は公開できない。 */
        }
        void deleteDeviceSecret(this.uid, this.device, this.identityCurve()).catch(() => {});
        onRevoked();
      },
      () => {},
    );
  }
  async listDevices() {
    const secret = await loadDeviceSecret(this.uid, this.device, this.identityCurve());
    return listDevices(this.signedInUser(), this.device, this.identityCurve(), secret);
  }
  async revokeDevice(target: string) {
    const secret = await loadDeviceSecret(this.uid, this.device, this.identityCurve());
    return revokeDevice(this.signedInUser(), this.device, this.identityCurve(), target, secret);
  }
  async unregisterPush(pushDevice: string) {
    const secret = await loadDeviceSecret(this.uid, this.device, this.identityCurve());
    return unregisterPushDevice(this.signedInUser(), this.device, this.identityCurve(), pushDevice, secret);
  }
  async eraseAccountDevices() {
    const secret = await loadDeviceSecret(this.uid, this.device, this.identityCurve());
    return eraseAccountDevices(this.signedInUser(), this.device, this.identityCurve(), secret);
  }
  /** 登録メールへコードを送らせる。返すのは次に送れるまでの秒数。 */
  sendDeviceCode() {
    return requestDeviceCode(
      this.signedInUser(),
      this.device,
      this.identityCurve(),
    );
  }
  async submitDeviceCode(code: string) {
    const result = await verifyDeviceCode(
      this.signedInUser(),
      this.device,
      this.identityCurve(),
      code.trim(),
      this.identityEd25519(),
    );
    if (result.verified) {
      if (result.secret) {
        await saveDeviceSecret(this.uid, this.device, this.identityCurve(), result.secret);
      }
      this.trustState = "trusted";
      this.rememberTrust();
    }
    return result;
  }
  private prepared = new Map<string, number>();
  private deviceWatches = new Map<string, () => void>();
  private deviceRevision = 0;
  private pushKeys = "";
  private keyRevision = 0;
  private cachingPushKeys: Promise<void> | null = null;
  private receiving: Promise<void> | null = null;
  private receiveAgain = false;
  async cacheNotificationKeys() {
    if (this.cachingPushKeys) return this.cachingPushKeys;
    this.cachingPushKeys = this.cacheNotificationKeysOnce().finally(() => {
      this.cachingPushKeys = null;
    });
    return this.cachingPushKeys;
  }
  private async cacheNotificationKeysOnce() {
    const preferences = await pushSettings(this.uid);
    if (!preferences?.enabled || !preferences.showBody) return;
    // セッションが変わったときだけ書き出す。通常の送受信ごとに全鍵を走査しない。
    const revision = `${preferences.revision || 0}:${this.keyRevision}`;
    if (!preferences.sealed || revision !== this.pushKeys) {
      const keys = (await this.exclusive(() =>
        this.machine.exportRoomKeys(() => true),
      )) as string;
      await savePushKeys(this.uid, keys);
      const saved = await pushSettings(this.uid);
      if (saved?.sealed && saved.revision === preferences.revision)
        this.pushKeys = revision;
    }
  }
  private watchDevices(members: string[]) {
    for (const uid of members)
      if (!this.deviceWatches.has(uid)) {
        let fingerprint: string | undefined;
        this.deviceWatches.set(
          uid,
          onSnapshot(this.devices(uid), (snapshot) => {
            const next = snapshot.docs
              .map((row) => `${row.id}:${row.data().json}`)
              .sort()
              .join("|");
            if (fingerprint !== undefined && fingerprint !== next) {
              this.deviceRevision++;
              this.prepared.clear();
            }
            fingerprint = next;
          }),
        );
      }
  }
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => {
      if (this.closed) throw new Error("暗号鍵は閉じられています");
      return operation();
    });
    this.queue = next.catch(() => {});
    return next;
  }
  private constructor(
    private machine: OlmMachine,
    private uid: string,
    private device: string,
    private releaseStore: () => void,
  ) {}

  static async open(uid: string): Promise<WebCrypto> {
    await checkActiveOwner(uid);
    const wasmUrl = new URL(
      "../node_modules/@matrix-org/matrix-sdk-crypto-wasm/pkg/matrix_sdk_crypto_wasm_bg.wasm",
      import.meta.url,
    );
    await loadCryptoWasm(wasmUrl);
    const releaseStore = await acquireCryptoStore(uid);
    try {
      const device = await durableCryptoDevice(uid);
      const storeName = `rinowa-web-crypto-${uid}`;
      const key = await cryptoStoreKey(uid, storeName);
      let store: StoreHandle | undefined;
      try {
        store = key ? await StoreHandle.openWithKey(storeName, key) : undefined;
      } finally {
        key?.fill(0);
      }
      let machine: OlmMachine;
      try {
        machine = store
          ? await OlmMachine.initFromStore(
              new UserId(matrixUser(uid)),
              new DeviceId(device),
              store,
            )
          : await OlmMachine.initialize(
              new UserId(matrixUser(uid)),
              new DeviceId(device),
              storeName,
            );
      } finally {
        store?.free();
      }
      try {
        assertActiveOwner(uid);
      } catch (error) {
        machine.close();
        throw error;
      }
      return new WebCrypto(machine, uid, device, releaseStore);
    } catch (error) {
      releaseStore();
      throw error;
    }
  }

  private devices(uid: string) {
    return collection(db, "users", uid, "cryptoDevices");
  }
  private oneTime(uid: string, device: string) {
    return collection(db, "users", uid, "cryptoDevices", device, "oneTimeKeys");
  }
  private inbox(uid: string) {
    return collection(db, "users", uid, "toDevice");
  }

  private keyCount = -1;
  private keyCountedAt = 0;

  /**
   * 公開してあるワンタイム鍵の数。件数だけをサーバーに聞く（文書を読んで数えると、鍵の数だけ読み取りを使う）。
   * 受信のたびに聞くほどの値ではないので、公開した直後以外は1分おき。
   */
  private async oneTimeCount(fresh: boolean): Promise<number> {
    if (!fresh && this.keyCount >= 0 && Date.now() - this.keyCountedAt < 60000)
      return this.keyCount;
    const keys = this.oneTime(this.uid, this.device);
    try {
      this.keyCount = (await getCountFromServer(keys)).data().count;
      this.keyCountedAt = Date.now();
    } catch (error) {
      // 集計は通信が要る。つながらないときは、前に聞いた数か手元の控えで進める。
      if (this.keyCount < 0) this.keyCount = (await getDocs(keys)).size;
    }
    return this.keyCount;
  }

  /** エンジンに渡す在庫の数。書かないとエンジンは0個とみなし、呼ぶたびに鍵を作り足す。 */
  private async keyCounts() {
    return new Map([["signed_curve25519", await this.oneTimeCount(false)]]);
  }

  private async upload(body: string): Promise<string> {
    const data = JSON.parse(body);
    const batch = writeBatch(db);
    const fallback = Object.keys(data.fallback_keys || {}).length
      ? JSON.stringify(data.fallback_keys)
      : null;
    // fallback key だけを入れ替える回もある。merge にして、書かない項目を消さない。
    if (data.device_keys || fallback)
      batch.set(
        doc(this.devices(this.uid), this.device),
        {
          deviceId: this.device,
          ...(data.device_keys && { json: JSON.stringify(data.device_keys) }),
          ...(fallback && { fallback }),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    for (const [id, value] of Object.entries(data.one_time_keys || {})) {
      batch.set(doc(this.oneTime(this.uid, this.device), keyId(id)), {
        json: JSON.stringify(value),
      });
    }
    await batch.commit();
    const count = await this.oneTimeCount(true);
    return JSON.stringify({
      one_time_key_counts: { signed_curve25519: count },
    });
  }

  /**
   * 相手の端末の鍵の一覧。手元に控えがあれば、サーバーの返事を最大3秒だけ待ち、間に合わなければ控えで進める。
   * 通信が悪いときに、送信が鍵の一覧の取得で止まらないように。控えが無いとき（初めての相手）は、返事を待つ。
   */
  private async devicesWithin(uid: string) {
    const reference = this.devices(uid);
    const server = getDocs(reference);
    server.catch(() => {});
    const cached = await getDocsFromCache(reference).catch(() => null);
    if (!cached || cached.empty) return server;
    const answer = await Promise.race([
      server.catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    return answer ?? cached;
  }

  private async queryKeys(body: string): Promise<string> {
    const request = JSON.parse(body);
    const deviceKeys: Record<string, Record<string, unknown>> = {};
    for (const id of Object.keys(request.device_keys || {})) {
      const uid = firebaseUser(id);
      if (!uid) continue;
      const result = await this.devicesWithin(uid);
      const keys: Record<string, unknown> = {};
      result.forEach((item) => {
        if (item.data().json) keys[item.id] = JSON.parse(item.data().json);
      });
      if (Object.keys(keys).length) deviceKeys[id] = keys;
    }
    return JSON.stringify({ device_keys: deviceKeys, failures: {} });
  }

  private async claimKeys(body: string): Promise<string> {
    const request = JSON.parse(body);
    const result: Record<string, Record<string, Record<string, unknown>>> = {};
    for (const [id, devices] of Object.entries(request.one_time_keys || {}) as [
      string,
      Record<string, string>,
    ][]) {
      const uid = firebaseUser(id);
      if (!uid) continue;
      for (const device of Object.keys(devices)) {
        const candidates = await getDocs(
          query(this.oneTime(uid, device), limit(5)),
        );
        for (const candidate of candidates.docs) {
          const claimed = await runTransaction(db, async (tx) => {
            const fresh = await tx.get(candidate.ref);
            if (!fresh.exists() || !fresh.data().json) return null;
            tx.delete(candidate.ref);
            return JSON.parse(fresh.data().json);
          });
          if (!claimed) continue;
          (result[id] ||= {})[device] = {
            [originalKeyId(candidate.id)]: claimed,
          };
          break;
        }
        if (result[id]?.[device]) continue;
        // ワンタイム鍵が尽きている（他人に全部消された場合も）。何度でも使える fallback key で始める。
        const published = (await getDoc(doc(this.devices(uid), device))).data()
          ?.fallback;
        if (typeof published === "string")
          (result[id] ||= {})[device] = JSON.parse(published);
      }
    }
    return JSON.stringify({ one_time_keys: result, failures: {} });
  }

  private async sendToDevice(body: string, eventType: string): Promise<void> {
    const data = JSON.parse(body);
    const messages = data.messages || data;
    for (const [id, devices] of Object.entries(messages) as [
      string,
      Record<string, unknown>,
    ][]) {
      const uid = firebaseUser(id);
      if (!uid) continue;
      for (const [recipientDeviceId, content] of Object.entries(devices)) {
        await addDoc(this.inbox(uid), {
          senderId: this.uid,
          recipientDeviceId,
          eventType,
          body: JSON.stringify(content),
          createdAt: serverTimestamp(),
        });
      }
    }
  }

  private async dispatch(request: Outgoing): Promise<void> {
    let reply = "{}";
    switch (request.type) {
      case RequestType.KeysUpload:
        reply = await this.upload(request.body);
        break;
      case RequestType.KeysQuery:
        reply = await this.queryKeys(request.body);
        break;
      case RequestType.KeysClaim:
        reply = await this.claimKeys(request.body);
        break;
      case RequestType.ToDevice:
        await this.sendToDevice(
          request.body,
          request.event_type || "m.room.encrypted",
        );
        break;
      case RequestType.SignatureUpload:
        reply = '{"failures":{}}';
        break;
      case RequestType.RoomMessage:
        reply = '{"event_id":"$rinowa"}';
        break;
    }
    await this.exclusive(() =>
      this.machine.markRequestAsSent(request.id, request.type, reply),
    );
  }

  async pump(): Promise<void> {
    for (let round = 0; round < 8; round++) {
      const requests = (await this.exclusive(() =>
        this.machine.outgoingRequests(),
      )) as Outgoing[];
      if (!requests.length) break;
      for (const request of requests) await this.dispatch(request);
    }
  }

  receive(): Promise<void> {
    if (this.receiving) {
      this.receiveAgain = true;
      return this.receiving;
    }
    this.receiving = (async () => {
      do {
        this.receiveAgain = false;
        await this.receiveLocked();
      } while (this.receiveAgain && !this.closed);
    })().finally(() => {
      this.receiving = null;
    });
    return this.receiving;
  }

  private async receiveLocked(): Promise<void> {
    const snapshot = await getDocs(
      query(
        this.inbox(this.uid),
        where("recipientDeviceId", "==", this.device),
        limit(500),
      ),
    );
    const ownKey = this.machine.identityKeys.curve25519.toBase64();
    const addressed = snapshot.docs.filter((item) => {
      const value = item.data();
      if (value.recipientDeviceId && value.recipientDeviceId !== this.device)
        return false;
      try {
        const content = JSON.parse(value.body);
        return (
          value.eventType === "m.room.encrypted" &&
          !!content.ciphertext?.[ownKey]
        );
      } catch {
        return false;
      }
    });
    const events = addressed.flatMap((item) => {
      const value = item.data();
      if (!value.senderId || !value.eventType || !value.body) return [];
      return [
        {
          sender: matrixUser(value.senderId),
          type: value.eventType,
          content: JSON.parse(value.body),
        },
      ];
    });
    const count = await this.oneTimeCount(false);
    const processed = await this.exclusive(() =>
      this.machine.receiveSyncChanges(
        JSON.stringify(events),
        new DeviceLists([], []),
        new Map([["signed_curve25519", count]]),
        // 渡すと、エンジンが fallback key を作って週1回入れ替える。
        new Set(["signed_curve25519"]),
        settings(),
      ),
    );
    for (const item of processed)
      if (item instanceof DecryptedToDeviceEvent) {
        const event = JSON.parse(item.rawEvent);
        if (
          event.type !== HISTORY_EVENT ||
          event.sender !== matrixUser(this.uid) ||
          !this.historyRequest
        )
          continue;
        const transfer = this.historyParts.accept(
          event.content || {},
          this.historyRequest,
        );
        if (transfer)
          try {
            const keys = OlmMachine.decryptExportedRoomKeys(
              transfer.file,
              transfer.password,
            );
            await this.exclusive(() =>
              this.machine.importExportedRoomKeys(keys, () => {}),
            );
            localStorage.setItem(this.historyKey("done"), "1");
            window.dispatchEvent(new Event("rinowa-history-synced"));
          } catch {
            window.dispatchEvent(new Event("rinowa-history-retry"));
          }
      }
    if (events.length) {
      this.keyRevision++;
      window.dispatchEvent(new Event("rinowa-room-keys"));
    }
    // 最初に見たものは、再読み込みをまたいでも残す。受け取ってから保存するまでに
    // 落ちても、会話の鍵の唯一の写しを失わないように。
    const ledgerKey = `rinowa-web-mailbox:${this.uid}:${this.device}`;
    const prior = new Set<string>(
      JSON.parse(localStorage.getItem(ledgerKey) || "[]"),
    );
    const current = addressed.map((item) => item.id);
    assertActiveOwner(this.uid);
    localStorage.setItem(ledgerKey, JSON.stringify(current));
    const removable = addressed.filter((item) => prior.has(item.id));
    for (let start = 0; start < removable.length; start += 400) {
      const batch = writeBatch(db);
      removable
        .slice(start, start + 400)
        .forEach((item) => batch.delete(item.ref));
      void batch.commit().catch(() => {});
    }
    void this.cacheNotificationKeys().catch(() => {});
  }


  encrypt(
    conversationId: string,
    members: string[],
    plaintext: string,
  ): Promise<string> {
    return this.transport(() =>
      this.encryptLocked(conversationId, members, plaintext),
    );
  }

  private async encryptLocked(
    conversationId: string,
    members: string[],
    plaintext: string,
  ): Promise<string> {
    await this.prepareLocked(conversationId, members);
    const sealed = (await this.exclusive(() =>
      this.machine.encryptRoomEvent(
        new RoomId(matrixRoom(conversationId)),
        "m.room.message",
        JSON.stringify({ body: plaintext }),
      ),
    )) as string;
    void this.cacheNotificationKeys().catch(() => {});
    return sealed;
  }

  prepareRoom(conversationId: string, members: string[]) {
    return this.transport(() => this.prepareLocked(conversationId, members));
  }

  private async prepareLocked(conversationId: string, members: string[]) {
    this.watchDevices(members);
    const room = new RoomId(matrixRoom(conversationId));
    const users = members.map((uid) => new UserId(matrixUser(uid)));
    const signature = `${conversationId}|${[...members].sort().join(",")}`;
    const revision = this.deviceRevision;
    if (Date.now() - (this.prepared.get(signature) || 0) > 60000) {
      const counts = await this.keyCounts();
      await this.exclusive(() =>
        this.machine.receiveSyncChanges(
          "[]",
          new DeviceLists(
            users.map((uid) => new UserId(uid.toString())),
            [],
          ),
          counts,
          undefined,
          settings(),
        ),
      );
      await this.exclusive(() =>
        this.machine.updateTrackedUsers(
          users.map((uid) => new UserId(uid.toString())),
        ),
      );
      await this.pump();
    }
    const missing = (await this.exclusive(() =>
      this.machine.getMissingSessions(
        users.map((uid) => new UserId(uid.toString())),
      ),
    )) as Outgoing | undefined;
    if (missing) await this.dispatch(missing);
    await this.pump();
    const encryption = new EncryptionSettings();
    encryption.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
    encryption.historyVisibility = HistoryVisibility.Joined;
    encryption.rotationPeriod = 604800000000n;
    encryption.rotationPeriodMessages = 100n;
    encryption.sharingStrategy = CollectStrategy.allDevices();
    const shares = (await this.exclusive(() =>
      this.machine.shareRoomKey(room, users, encryption),
    )) as Outgoing[];
    if (shares.length) this.keyRevision++;
    for (const share of shares) await this.dispatch(share);
    for (const uid of members.filter((id) => id !== this.uid)) {
      const devices = await this.exclusive(() =>
        this.machine.getUserDevices(new UserId(matrixUser(uid)), 10),
      );
      if (!devices.devices().length)
        throw new Error("相手の暗号鍵がまだ登録されていません");
    }
    if (revision === this.deviceRevision)
      this.prepared.set(signature, Date.now());
  }

  decrypt(
    conversationId: string,
    sender: string,
    ciphertext: string,
  ): Promise<string | null> {
    return this.exclusive(
      async () =>
        (await this.decryptLocked(conversationId, sender, ciphertext))
          .plaintext,
    );
  }

  decryptStatus(
    conversationId: string,
    sender: string,
    ciphertext: string,
  ): Promise<Decrypted> {
    return this.exclusive(() =>
      this.decryptLocked(conversationId, sender, ciphertext),
    );
  }

  private async decryptLocked(
    conversationId: string,
    sender: string,
    ciphertext: string,
  ): Promise<Decrypted> {
    try {
      const event = JSON.stringify({
        type: "m.room.encrypted",
        sender: matrixUser(sender),
        event_id: "$rinowa",
        origin_server_ts: Date.now(),
        content: JSON.parse(ciphertext),
      });
      const result = await this.machine.decryptRoomEvent(
        event,
        new RoomId(matrixRoom(conversationId)),
        settings(),
      );
      const shield = result.shieldState(false);
      try {
        if (
          shield.code === ShieldStateCode.MismatchedSender ||
          shield.code === ShieldStateCode.VerificationViolation
        ) {
          return { plaintext: null, problem: "invalid-message" };
        }
      } finally {
        shield.free();
      }
      const plaintext = JSON.parse(result.event).content?.body;
      return typeof plaintext === "string"
        ? { plaintext }
        : { plaintext: null, problem: "invalid-message" };
    } catch (error) {
      const missing =
        error instanceof MegolmDecryptionError &&
        (error.code === DecryptionErrorCode.MissingRoomKey ||
          error.code === DecryptionErrorCode.UnknownMessageIndex);
      return {
        plaintext: null,
        problem: missing ? "missing-key" : "invalid-message",
      };
    }
  }

  fingerprint() {
    return {
      id: this.device,
      key: this.machine.identityKeys.ed25519.toBase64(),
      trusted: true,
    };
  }

  exportBackupKeys(password: string) {
    return this.exclusive(async () =>
      OlmMachine.encryptExportedRoomKeys(
        await this.machine.exportRoomKeys(() => true),
        password,
        100000,
      ),
    );
  }
  importBackupKeys(file: string, password: string) {
    return this.exclusive(async () => {
      const keys = OlmMachine.decryptExportedRoomKeys(file, password);
      await this.machine.importExportedRoomKeys(keys, () => {});
      this.keyRevision++;
      void this.cacheNotificationKeys().catch(() => {});
      window.dispatchEvent(new Event("rinowa-history-synced"));
    });
  }

  // 同じアカウントの端末へ、過去の鍵を渡す。相手は、メールのコードで確認済みの端末だけ（Rules が見る）。
  async startHistorySync() {
    this.loadHistorySent();
    this.historyStops.push(
      onSnapshot(
        query(this.inbox(this.uid), where("recipientDeviceId", "==", this.device)),
        () => {
          void this.receive().catch(() => {});
        },
      ),
    );
    void this.receive().catch(() => {});
    let running = false,
      again = false;
    const synchronize = async () => {
      if (this.closed) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          await this.synchronizeHistory();
        } while (again && !this.closed);
      } catch {
        /* 次の更新か定期のやり直しで、暗号化した受け渡しを再開する。 */
      } finally {
        running = false;
      }
    };
    this.historyStops.push(
      onSnapshot(
        query(
          collection(db, "users", this.uid, "settings"),
          where("kind", "==", HISTORY_KIND),
        ),
        () => {
          void synchronize();
        },
      ),
    );
    // 依頼が、依頼した端末の公開鍵より先に届くことがある。
    // 定期のやり直しを待たず、その端末が見えたらすぐにやり直す。
    this.historyStops.push(
      onSnapshot(this.devices(this.uid), () => {
        void synchronize();
      }),
    );
    const bootstrap = async () => {
      await this.transport(() => this.pump());
      // 頼むのは、まだ一度も受け取っていない端末だけ。あとは読めないメッセージが出たときに頼む。
      if (
        !this.closed &&
        !this.historyRequest &&
        !localStorage.getItem(this.historyKey("done"))
      )
        await this.requestHistorySync();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void bootstrap().catch(() => {});
        void synchronize();
      }
    }, 30000);
    this.historyStops.push(() => clearInterval(timer));
    // 他の端末が依頼に答える前に、この端末の身元を公開しておく。
    await bootstrap();
  }

  requestHistorySync() {
    return (async () => {
      const request = crypto.randomUUID();
      this.historyAskedAt = Date.now();
      // Firestore の書き込み確認より先に返事が届くことがある。
      // 依頼を出す前から受け付けておく。
      this.historyRequest = request;
      this.historyParts.clear();
      try {
        await setDoc(
          doc(db, "users", this.uid, "settings", `history-sync-${this.device}`),
          {
            kind: HISTORY_KIND,
            device: this.device,
            request,
            curve25519: this.machine.identityKeys.curve25519.toBase64(),
            createdAt: serverTimestamp(),
          },
        );
      } catch (error) {
        if (this.historyRequest === request) this.historyRequest = "";
        throw error; // 立ち上げのやり直しで、新しい依頼を出すことがある。
      }
      void this.wakePhones().catch(() => {
        /* 起こせなくても、スマホでアプリを開けば渡る。 */
      });
    })();
  }

  private synchronizeHistory(): Promise<void> {
    const next = this.historySyncQueue.then(() =>
      this.synchronizeHistoryOnce(),
    );
    this.historySyncQueue = next.catch(() => {});
    return next;
  }
  private async synchronizeHistoryOnce() {
    const pending = (
      await getDocs(
        query(
          collection(db, "users", this.uid, "settings"),
          where("kind", "==", HISTORY_KIND),
        ),
      )
    ).docs
      .map((doc) => doc.data())
      .filter(
        (value) =>
          value.device !== this.device &&
          typeof value.device === "string" &&
          typeof value.request === "string" &&
          value.request.length <= 100 &&
          value.createdAt?.toMillis() > Date.now() - 7 * 86400000 &&
          this.historySent.get(value.device) !== value.request,
      );
    if (!pending.length) return;
    const plans = await this.transport(async () => {
      const self = new UserId(matrixUser(this.uid));
      const counts = await this.keyCounts();
      await this.exclusive(() =>
        this.machine.receiveSyncChanges(
          "[]",
          new DeviceLists([self], []),
          counts,
          undefined,
          settings(),
        ),
      );
      await this.exclusive(() =>
        this.machine.updateTrackedUsers([new UserId(matrixUser(this.uid))]),
      );
      await this.pump();
      const missing = (await this.exclusive(() =>
        this.machine.getMissingSessions([new UserId(matrixUser(this.uid))]),
      )) as Outgoing | undefined;
      if (missing) await this.dispatch(missing);
      const devices = (
        await this.exclusive(() =>
          this.machine.getUserDevices(new UserId(matrixUser(this.uid)), 10),
        )
      ).devices();
      const verified = pending.filter((value) =>
        devices.some(
          (device) =>
            device.deviceId.toString() === value.device &&
            device.curve25519Key?.toBase64() === value.curve25519,
        ),
      );
      // 鍵を公開できるのは確認済みの端末だけ（Rules が見る）。ここまで残った要求は、公開鍵が一致した確認済みの端末のもの。
      const authorized = verified;
      if (!authorized.length) return [];
      const password = Array.from(
        crypto.getRandomValues(new Uint8Array(32)),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");
      const file = OlmMachine.encryptExportedRoomKeys(
        (await this.exclusive(() =>
          this.machine.exportRoomKeys(() => true),
        )) as string,
        password,
        100000,
      );
      const total = Math.ceil(file.length / HISTORY_CHUNK);
      if (total > HISTORY_LIMIT)
        throw new Error("履歴の同期サイズが上限を超えました");
      return authorized.flatMap((value) => {
        const device = devices.find(
          (device) =>
            device.deviceId.toString() === value.device &&
            device.curve25519Key?.toBase64() === value.curve25519,
        );
        return device
          ? [
              {
                value,
                device,
                transfer: crypto.randomUUID(),
                file,
                password,
                total,
              },
            ]
          : [];
      });
    });
    for (const { value, device, transfer, file, password, total } of plans) {
      for (let index = 0; index < total; index++) {
        const encrypted = await this.exclusive(() =>
          device.encryptToDeviceEvent(
            HISTORY_EVENT,
            {
              request: value.request,
              transfer,
              index,
              total,
              password,
              part: file.slice(
                index * HISTORY_CHUNK,
                (index + 1) * HISTORY_CHUNK,
              ),
            },
            CollectStrategy.allDevices(),
          ),
        );
        await this.sendToDevice(
          JSON.stringify({
            messages: {
              [matrixUser(this.uid)]: {
                [value.device]: JSON.parse(encrypted as string),
              },
            },
          }),
          "m.room.encrypted",
        );
      }
      this.historySent.set(value.device, value.request);
      localStorage.setItem(
        this.historyKey("sent"),
        JSON.stringify(Object.fromEntries(this.historySent)),
      );
    }
  }

  devicesOf(uid: string) {
    return this.transport(async () => {
      const user = new UserId(matrixUser(uid));
      const counts = await this.keyCounts();
      await this.exclusive(() =>
        this.machine.receiveSyncChanges(
          "[]",
          new DeviceLists([user], []),
          counts,
          undefined,
          settings(),
        ),
      );
      await this.exclusive(() =>
        this.machine.updateTrackedUsers([new UserId(matrixUser(uid))]),
      );
      await this.pump();
      const devices = await this.exclusive(() =>
        this.machine.getUserDevices(new UserId(matrixUser(uid)), 10),
      );
      return devices.devices().map((device) => ({
        id: device.deviceId.toString(),
        key: device.ed25519Key?.toBase64() || "",
        trusted: device.isLocallyTrusted(),
      }));
    });
  }

  trust(uid: string, deviceId: string, verified: boolean) {
    return this.exclusive(async () => {
      const devices = await this.machine.getUserDevices(
        new UserId(matrixUser(uid)),
        10,
      );
      const device = devices
        .devices()
        .find((device) => device.deviceId.toString() === deviceId);
      if (!device) throw new Error("端末が見つかりません");
      await device.setLocalTrust(
        verified ? LocalTrust.Verified : LocalTrust.Unset,
      );
    });
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.historyStops.forEach((stop) => stop());
    this.historyParts.clear();
    this.deviceWatches.forEach((stop) => stop());
    this.deviceWatches.clear();
    return (this.closing = Promise.allSettled([
      this.queue,
      this.transportQueue,
      this.receiving,
    ]).then(() => {
      try {
        this.machine.close();
      } finally {
        this.prepared.clear();
        this.historySent.clear();
        this.pushKeys = "";
        this.releaseStore();
      }
    }));
  }
}
