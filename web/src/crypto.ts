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
  documentId,
  getCountFromServer,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  onSnapshot,
  orderBy,
  startAfter,
  where,
  writeBatch,
  type DocumentData,
  type QueryDocumentSnapshot,
} from "firebase/firestore";
import { signInWithCustomToken } from "firebase/auth";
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
import { keepListening, StalledError, within } from "./resilience";
import {
  DeviceVerificationError,
  checkDeviceStatus,
  deleteAccount,
  listDevices,
  openDeviceSession,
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

/**
 * 相手がサーバーに置いた JSON。形は Rules でも縛りきれないので、壊れていれば「無い」とみなす。
 * 1台の壊れた鍵のために、グループの全員へ送れなくなってはいけない。
 */
function peerObject(json: unknown): Record<string, unknown> | null {
  try {
    const value = typeof json === "string" ? JSON.parse(json) : null;
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
/** 鍵の名前。違う形のものを1つでも混ぜると、暗号の部品は返事を丸ごと断る。 */
const claimable = (id: string) => /^signed_curve25519:[A-Za-z0-9+/=_-]+$/.test(id);

type Outgoing = {
  id: string;
  type: RequestType;
  body: string;
  event_type?: string;
};
/** 相手の端末が、まだ鍵を公開していない。相手が Rinowa を開けば送れるようになる。 */
export class PeerNotReadyError extends Error {
  constructor() {
    super("相手の暗号鍵がまだ登録されていません。相手が Rinowa を開くと送れるようになります");
    this.name = "PeerNotReadyError";
  }
}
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
  // 閉じたあとにも聞かれるので、開いたときに控えておく。
  private identityCurve() {
    return this.identity.curve;
  }
  private identityEd25519() {
    return this.identity.ed25519;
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
        this.trustState = await this.sealSession();
        if (this.trustState !== "trusted") return;
        // 起動は待たせずに、サーバーの記録と見比べる。食い違いは watchRevocation が受け取る。
        this.recheck = this.recheckTrust().catch(() => true);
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
      if (result.verified && result.secret) {
        await saveDeviceSecret(this.uid, this.device, this.identityCurve(), result.secret);
      }
      this.trustState = result.verified ? await this.sealSession() : "needed";
    } catch {
      this.trustState = "failed";
    }
    if (this.trustState === "trusted") this.rememberTrust();
  }
  /**
   * ログインの証明を、この端末の印が入ったものに替える。もう入っていれば何もしない。
   *
   * 印は証明を更新しても残るが、ログインし直したときと、退会などの本人確認のあとは消える。
   * 印が無いと、Rules はこの端末の読み書きを全部断る。
   */
  private async sealSession(): Promise<"trusted" | "needed" | "failed"> {
    const user = this.signedInUser();
    let marked: unknown;
    try {
      marked = (await within(5000, user.getIdTokenResult())).claims.device;
    } catch {
      // 圏外などで証明を更新できない。前に替えてあれば印は残っているので、手元の情報で開く。
      return "trusted";
    }
    if (marked === this.device) return "trusted";
    const secret = await loadDeviceSecret(this.uid, this.device, this.identityCurve());
    if (!secret) return "needed";
    try {
      const token = await openDeviceSession(user, this.device, this.identityCurve(), secret);
      this.signedInUser();
      await signInWithCustomToken(auth, token);
      return "trusted";
    } catch (error) {
      // 403 は、取り消されたか、合言葉が違う。メールの確認からやり直せば戻れる。
      return error instanceof DeviceVerificationError && error.status === 403 ? "needed" : "failed";
    }
  }
  /** 本人確認やログイン方法の追加で、証明が新しくなったあとに呼ぶ。 */
  async renewSession() {
    if ((await this.sealSession()) !== "trusted") throw new Error("この端末の確認が必要です。アプリを開き直してください。");
  }
  private recheck: Promise<boolean> | null = null;
  /**
   * サーバーでも確認済みか。サーバーに記録が無ければ、鍵を公開できず、誰からも届かない端末になる。
   * 記録が1台も無いアカウントでは、ここで合言葉が新しく発行されるので、必ず保存する。
   */
  async recheckTrust(): Promise<boolean> {
    const result = await checkDeviceStatus(this.signedInUser(), this.device, this.identityCurve(), this.identityEd25519());
    if (result.verified && result.secret)
      await saveDeviceSecret(this.uid, this.device, this.identityCurve(), result.secret);
    return result.verified;
  }
  private forgetTrust() {
    this.trustState = "needed";
    try {
      localStorage.removeItem(this.trustCacheKey());
    } catch {
      /* 消せなくても、サーバーが断るので鍵は公開できない。 */
    }
    void deleteDeviceSecret(this.uid, this.device, this.identityCurve()).catch(() => {});
  }
  /**
   * 別の端末からこの端末が取り消されたら知らせる。確認済みの記録を忘れ、次の起動でメールの確認に戻す。
   * 記録はサーバーしか書けないので、失効の印が付いたことは信用してよい。
   */
  watchRevocation(onRevoked: () => void) {
    let stopped = false;
    const lost = () => {
      if (stopped) return;
      stopped = true;
      this.forgetTrust();
      onRevoked();
    };
    void this.recheck?.then((verified) => {
      if (!verified && !this.closed) lost();
    });
    const stop = keepListening((alive, failed) => onSnapshot(
      doc(db, "users", this.uid, "trustedDevices", this.device),
      // 保存分から届いた状態が、サーバーの確かな状態に変わった知らせも受ける。
      { includeMetadataChanges: true },
      (snapshot) => {
        alive();
        // ブラウザに残っていた古い「取り消し済み」は、いまの状態とは限らない。確認し直したあとでも
        // 最初にそれが届き、再読み込み → また古い保存分、を止まらなく繰り返していた。
        // 判断するのは、サーバーが確かめた状態だけ。
        if (snapshot.metadata.fromCache) return;
        if (snapshot.data()?.revoked === true) lost();
      },
      failed,
    ));
    return () => {
      stopped = true;
      stop();
    };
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
  /** [proof] は、本人確認の直後の証明。 */
  async deleteAccount(proof: string) {
    const secret = await loadDeviceSecret(this.uid, this.device, this.identityCurve());
    return deleteAccount(this.signedInUser(), this.device, this.identityCurve(), secret, proof);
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
      this.trustState = await this.sealSession();
      if (this.trustState !== "trusted") throw new StalledError();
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
          }, () => {
            // 切れた見張りを残すと、相手の新しい端末に二度と気づけない。次の送信で見張り直す。
            this.deviceWatches.delete(uid);
            this.prepared.clear();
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
  private identity: { curve: string; ed25519: string };
  private constructor(
    private machine: OlmMachine,
    private uid: string,
    private device: string,
    private releaseStore: () => void,
  ) {
    const keys = machine.identityKeys;
    this.identity = { curve: keys.curve25519.toBase64(), ed25519: keys.ed25519.toBase64() };
  }

  /** [onBusy] は、別のタブが使っていて待っているときに呼ばれる。そのタブが閉じれば、続きから開く。 */
  static async open(uid: string, onBusy?: () => void): Promise<WebCrypto> {
    await checkActiveOwner(uid);
    const wasmUrl = new URL(
      "../node_modules/@matrix-org/matrix-sdk-crypto-wasm/pkg/matrix_sdk_crypto_wasm_bg.wasm",
      import.meta.url,
    );
    await loadCryptoWasm(wasmUrl);
    const releaseStore = await acquireCryptoStore(uid, onBusy);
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
      this.keyCount = (await within(8000, getCountFromServer(keys))).data().count;
      this.keyCountedAt = Date.now();
    } catch {
      // 集計は通信が要る。つながらないときは、前に聞いた数で進める。一度も聞けていなければ、
      // 足りていることにする（数は控えない）。0 と伝えると、要らない鍵を作り足してしまう。
      if (this.keyCount < 0) return 50;
    }
    return this.keyCount;
  }

  /** エンジンに渡す在庫の数。書かないとエンジンは0個とみなし、呼ぶたびに鍵を作り足す。 */
  private async keyCounts() {
    return new Map([["signed_curve25519", await this.oneTimeCount(false)]]);
  }

  private identityPublished = false;

  /**
   * 自分の公開鍵がサーバーに無ければ、出し直す。
   *
   * 端末を取り消すと、サーバーは公開鍵を消す。メールで確認し直しても、暗号の部品は「公開済み」と
   * 覚えたままで、二度と出さない。すると相手からこの端末が見えず、新着はずっと読めない。
   * 形と署名は Matrix の device_keys そのもので、署名も暗号の部品に任せる。
   */
  private async ensurePublished() {
    if (this.identityPublished || this.trustState !== "trusted") return;
    const reference = doc(this.devices(this.uid), this.device);
    const row = (await within(10000, getDocFromServer(reference))).data();
    if (typeof row?.fallback === "string") this.rememberFallback(row.fallback);
    const fallback = localStorage.getItem(this.fallbackSlot());
    if (typeof row?.json !== "string") {
      const user = matrixUser(this.uid);
      const id = `ed25519:${this.device}`;
      const body = {
        algorithms: ["m.olm.v1.curve25519-aes-sha2", "m.megolm.v1.aes-sha2"],
        device_id: this.device,
        keys: { [`curve25519:${this.device}`]: this.identityCurve(), [id]: this.identityEd25519() },
      };
      const signed = JSON.parse(
        (await this.exclusive(() => this.machine.sign(JSON.stringify({ ...body, user_id: user })))).asJSON(),
      );
      // 項目の順番は Rules が見ている（公開鍵の差し替えを防ぐため）。
      const json = JSON.stringify({ ...body, signatures: { [user]: { [id]: signed[user][id] } }, user_id: user });
      await within(
        20000,
        setDoc(
          reference,
          { deviceId: this.device, json, ...(fallback && { fallback }), updatedAt: serverTimestamp() },
          { merge: true },
        ),
      );
    } else if (!row.fallback && fallback) {
      await within(20000, setDoc(reference, { fallback, updatedAt: serverTimestamp() }, { merge: true }));
    }
    this.identityPublished = true;
  }

  /**
   * いま公開している fallback key（公開してよい側）の控え。
   * 取り消しで公開鍵と一緒に消えるが、暗号の部品は次の入れ替え（週1回）まで出し直さない。
   */
  private fallbackSlot() {
    return `rinowa-fallback:${this.uid}:${this.device}`;
  }
  private rememberFallback(value: string) {
    try {
      localStorage.setItem(this.fallbackSlot(), value);
    } catch {
      /* 控えられなくても、次の入れ替えで公開し直される。 */
    }
  }

  /** 退会が途中で止まったとき、この端末をまた使えるように戻す。 */
  async restorePublished() {
    await this.recheckTrust();
    await this.renewSession();
    this.identityPublished = false;
    await this.ensurePublished();
    // 消えたワンタイム鍵も作り直す。
    this.keyCountedAt = 0;
    await this.receive();
    await this.pump();
  }

  private async upload(body: string): Promise<string> {
    const data = JSON.parse(body);
    if (data.device_keys) this.identityPublished = true;
    else await this.ensurePublished();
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
    if (fallback) this.rememberFallback(fallback);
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
        const published = peerObject(item.data().json);
        if (published) keys[item.id] = published;
      });
      if (Object.keys(keys).length) deviceKeys[id] = keys;
    }
    return JSON.stringify({ device_keys: deviceKeys, failures: {} });
  }

  /** 1台分のワンタイム鍵を取る。尽きていれば、何度でも使える fallback key。それも無ければ null。 */
  private async claimOne(uid: string, device: string): Promise<Record<string, unknown> | null> {
    const candidates = await getDocs(query(this.oneTime(uid, device), limit(5)));
    for (const candidate of candidates.docs) {
      const id = originalKeyId(candidate.id);
      if (!claimable(id)) continue;
      // 読めるかどうかは、取り終えてから見る。中で投げると削除まで取り消され、壊れた鍵が残り続ける。
      const claimed = peerObject(
        await runTransaction(db, async (tx) => {
          const fresh = await tx.get(candidate.ref);
          if (!fresh.exists()) return null;
          tx.delete(candidate.ref);
          return fresh.data().json;
        }),
      );
      if (claimed) return { [id]: claimed };
    }
    // ワンタイム鍵が尽きている（他人に全部消された場合も）。何度でも使える fallback key で始める。
    const published = peerObject((await getDoc(doc(this.devices(uid), device))).data()?.fallback);
    const [id] = Object.keys(published || {}).filter(claimable);
    return id ? { [id]: published![id] } : null;
  }

  private async claimKeys(body: string): Promise<string> {
    const request = JSON.parse(body);
    const result: Record<string, Record<string, Record<string, unknown>>> = {};
    const wanted = Object.entries(
      (request.one_time_keys || {}) as Record<string, Record<string, string>>,
    ).flatMap(([id, devices]) => {
      const uid = firebaseUser(id);
      return uid ? Object.keys(devices).map((device) => ({ id, uid, device })) : [];
    });
    // 端末ごとに並べて取る。1台が詰まっても、ほかの端末の分は進める。
    const answers = await Promise.allSettled(
      wanted.map(async ({ id, uid, device }) => {
        this.withoutSession.add(`${uid}:${device}`);
        const key = await this.claimOne(uid, device);
        if (!key) return false;
        (result[id] ||= {})[device] = key;
        this.withoutSession.delete(`${uid}:${device}`);
        return true;
      }),
    );
    const failed = answers.find((answer) => answer.status === "rejected");
    if (failed && !answers.some((answer) => answer.status === "fulfilled" && answer.value))
      throw (failed as PromiseRejectedResult).reason;
    return JSON.stringify({ one_time_keys: result, failures: {} });
  }

  /**
   * 鍵を1つも出していなくて、封筒を渡せない端末（uid:端末）。
   * 渡せる端末が1台も無いまま封をすると、誰にも永久に読めないメッセージになる。
   */
  private withoutSession = new Set<string>();

  /**
   * 封筒を相手の受信箱に置く。まとめて1回で書くので、一部の端末にだけ届くことが無い。
   * 失敗は必ず投げる。黙って進めると、鍵を渡したことになり、相手は永久に読めない。
   */
  private async sendToDevice(body: string, eventType: string): Promise<void> {
    const data = JSON.parse(body);
    const letters: { uid: string; recipientDeviceId: string; body: string }[] = [];
    for (const [id, devices] of Object.entries(data.messages || data) as [
      string,
      Record<string, unknown>,
    ][]) {
      const uid = firebaseUser(id);
      if (!uid) continue;
      for (const [recipientDeviceId, content] of Object.entries(devices))
        letters.push({ uid, recipientDeviceId, body: JSON.stringify(content) });
    }
    for (let start = 0; start < letters.length; start += 400) {
      const batch = writeBatch(db);
      for (const letter of letters.slice(start, start + 400))
        batch.set(doc(this.inbox(letter.uid)), {
          senderId: this.uid,
          recipientDeviceId: letter.recipientDeviceId,
          eventType,
          body: letter.body,
          createdAt: serverTimestamp(),
        });
      await within(20000, batch.commit());
    }
  }

  private async dispatch(request: Outgoing): Promise<void> {
    let reply = "{}";
    switch (request.type) {
      case RequestType.KeysUpload:
        reply = await within(30000, this.upload(request.body));
        break;
      case RequestType.KeysQuery:
        reply = await within(20000, this.queryKeys(request.body));
        break;
      case RequestType.KeysClaim:
        reply = await within(20000, this.claimKeys(request.body));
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

  /**
   * この端末宛ての封筒を全部、届いた順に並べる。
   *
   * 順番が要る。文書の id は乱数なので、そのまま渡すと順不同になり、暗号の部品は飛ばした鍵を
   * 40通ぶんしか覚えられない。数日開かなかった端末は、たまった鍵の一部を永久に失っていた。
   * 件数で切るのも同じ理由でいけない。読めない封筒で埋められると、新しい鍵に届かなくなる。
   */
  private async mailbox(): Promise<QueryDocumentSnapshot<DocumentData>[]> {
    const mine = query(
      this.inbox(this.uid),
      where("recipientDeviceId", "==", this.device),
      orderBy(documentId()),
    );
    const rows: QueryDocumentSnapshot<DocumentData>[] = [];
    for (;;) {
      const last = rows.at(-1);
      const page = await getDocs(
        last ? query(mine, startAfter(last), limit(500)) : query(mine, limit(500)),
      );
      rows.push(...page.docs);
      if (page.size < 500 || rows.length >= 20000) break;
    }
    const at = (row: QueryDocumentSnapshot<DocumentData>) =>
      row.data({ serverTimestamps: "estimate" }).createdAt;
    return rows.sort(
      (a, b) =>
        (at(a)?.seconds || 0) - (at(b)?.seconds || 0) ||
        (at(a)?.nanoseconds || 0) - (at(b)?.nanoseconds || 0),
    );
  }

  private async deleteLetters(rows: QueryDocumentSnapshot<DocumentData>[]) {
    for (let start = 0; start < rows.length; start += 400) {
      const batch = writeBatch(db);
      rows.slice(start, start + 400).forEach((item) => batch.delete(item.ref));
      await batch.commit();
    }
  }

  /**
   * 封筒を作った端末の鍵を、送り主が公開しているか。確かめられなければ null。
   *
   * Rules が保証するのは「送り主のアカウントが置いた」ところまで。パスワードだけを知っている人も、
   * 確認していない端末で封筒を作り、本人の名前で置ける。暗号の部品が付ける印では、本物と見分けられない
   * （cross-signing を使っていないので、本物の端末も「署名なし」になる）。
   * 鍵を公開できるのはメールで確認した端末だけなので、公開されている鍵と見比べる。
   */
  private async publishedBySender(uid: string, curve: unknown): Promise<boolean | null> {
    if (typeof curve !== "string") return false;
    const known = await this.exclusive(() => this.machine.getUserDevices(new UserId(matrixUser(uid))));
    if (known.devices().some((device) => device.curve25519Key?.toBase64() === curve)) return true;
    try {
      const rows = await within(10000, getDocsFromServer(this.devices(uid)));
      return rows.docs.some((row) => {
        const keys = peerObject(row.data().json)?.keys as Record<string, unknown> | undefined;
        return keys?.[`curve25519:${row.id}`] === curve;
      });
    } catch {
      return null;
    }
  }

  private async receiveLocked(): Promise<void> {
    void this.ensurePublished().catch(() => {});
    const letters = await this.mailbox();
    const ownKey = this.identityCurve();
    const addressed: QueryDocumentSnapshot<DocumentData>[] = [],
      unreadable: QueryDocumentSnapshot<DocumentData>[] = [],
      events: { sender: string; type: string; content: unknown }[] = [];
    const senders = new Map<string, Promise<boolean | null>>();
    let undecided = false;
    for (const item of letters) {
      const value = item.data();
      let content: { ciphertext?: Record<string, unknown>; sender_key?: unknown } | null = null;
      try {
        content = JSON.parse(value.body);
      } catch {
        /* 下で、読めない封筒として片付ける。 */
      }
      if (
        !value.senderId ||
        value.eventType !== "m.room.encrypted" ||
        !content?.ciphertext?.[ownKey]
      ) {
        unreadable.push(item);
        continue;
      }
      const from = `${value.senderId} ${content.sender_key}`;
      if (!senders.has(from))
        senders.set(from, this.publishedBySender(value.senderId, content.sender_key));
      const genuine = await senders.get(from)!;
      if (genuine === null) {
        // 通信が切れて確かめられない。捨てずに残し、つながってから見直す。
        undecided = true;
        continue;
      }
      if (!genuine) {
        unreadable.push(item);
        continue;
      }
      addressed.push(item);
      events.push({ sender: matrixUser(value.senderId), type: value.eventType, content });
    }
    if (undecided) setTimeout(() => !this.closed && void this.receive().catch(() => {}), 10000);
    // 開けない封筒と、送り主を確かめられなかった封筒。残すと受信箱が詰まる。
    if (unreadable.length) void this.deleteLetters(unreadable).catch(() => {});
    const count = await this.oneTimeCount(false);
    const absorb = (batch: typeof events) =>
      this.exclusive(() =>
        this.machine.receiveSyncChanges(
          JSON.stringify(batch),
          new DeviceLists([], []),
          new Map([["signed_curve25519", count]]),
          // 渡すと、エンジンが fallback key を作って週1回入れ替える。
          new Set(["signed_curve25519"]),
          settings(),
        ),
      );
    const processed: unknown[] = [];
    // 空でも1回は通す。鍵の在庫が減ったことを、エンジンはここで知る。
    for (let start = 0; start === 0 || start < events.length; start += 200) {
      const batch = events.slice(start, start + 200);
      try {
        processed.push(...(await absorb(batch)));
      } catch (error) {
        if (this.closed || batch.length < 2) throw error;
        // 1通の壊れた封筒のために、ほかの鍵まで失わない。
        for (const event of batch) processed.push(...(await absorb([event]).catch(() => [])));
      }
    }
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
    // 最初に見たものは、再読み込みをまたいでも残す。受け取ってから保存するまでに
    // 落ちても、会話の鍵の唯一の写しを失わないように。
    const ledgerKey = `rinowa-web-mailbox:${this.uid}:${this.device}`;
    const prior = new Set<string>(
      JSON.parse(localStorage.getItem(ledgerKey) || "[]"),
    );
    const current = addressed.map((item) => item.id);
    assertActiveOwner(this.uid);
    localStorage.setItem(ledgerKey, JSON.stringify(current));
    void this.deleteLetters(addressed.filter((item) => prior.has(item.id))).catch(() => {});
    if (current.some((id) => !prior.has(id))) {
      // 封筒を送ってきた相手とは、もうやり取りできる。
      for (const item of addressed)
        for (const key of this.withoutSession)
          if (key.startsWith(`${item.data().senderId}:`)) this.withoutSession.delete(key);
      this.keyRevision++;
      window.dispatchEvent(new Event("rinowa-room-keys"));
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
    const others = members.filter((id) => id !== this.uid);
    let reachable = 0;
    for (const uid of others) {
      const devices = await this.exclusive(() =>
        this.machine.getUserDevices(new UserId(matrixUser(uid)), 10),
      );
      reachable += devices
        .devices()
        .filter((device) => !this.withoutSession.has(`${uid}:${device.deviceId.toString()}`)).length;
    }
    // グループでは、まだ準備のできていない1人のために全員への送信を止めない。
    // 誰一人読めないなら送らない。封をしても、あとから読めるようにする方法が無い。
    if (others.length && !reachable) throw new PeerNotReadyError();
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
          shield.code === ShieldStateCode.UnknownDevice ||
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
      key: this.identityEd25519(),
      trusted: true,
    };
  }

  /** 持っている会話の鍵の数。鍵が増えたかどうかを知るためだけに使う。 */
  roomKeyCount() {
    return this.exclusive(async () => (await this.machine.roomKeyCounts()).total);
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
      keepListening((alive, failed) =>
        onSnapshot(
          query(this.inbox(this.uid), where("recipientDeviceId", "==", this.device)),
          () => {
            alive();
            void this.receive().catch(() => {});
          },
          failed,
        ),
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
      keepListening((alive, failed) =>
        onSnapshot(
          query(
            collection(db, "users", this.uid, "settings"),
            where("kind", "==", HISTORY_KIND),
          ),
          () => {
            alive();
            void synchronize();
          },
          failed,
        ),
      ),
    );
    // 依頼が、依頼した端末の公開鍵より先に届くことがある。
    // 定期のやり直しを待たず、その端末が見えたらすぐにやり直す。
    this.historyStops.push(
      keepListening((alive, failed) =>
        onSnapshot(
          this.devices(this.uid),
          () => {
            alive();
            void synchronize();
          },
          failed,
        ),
      ),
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
            curve25519: this.identityCurve(),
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
    const authorized = await this.transport(async () => {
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
      // 鍵を公開できるのは確認済みの端末だけ（Rules が見る）。ここまで残った要求は、公開鍵が一致した確認済みの端末のもの。
      return pending.flatMap((value) => {
        const device = devices.find(
          (device) =>
            device.deviceId.toString() === value.device &&
            device.curve25519Key?.toBase64() === value.curve25519,
        );
        return device ? [{ value, device }] : [];
      });
    });
    if (!authorized.length) return;
    // 鍵の書き出しは時間がかかる。送信の列の外で行い、その間も送れるようにする。
    const plans = await (async () => {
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
      return authorized.map(({ value, device }) => ({
        value,
        device,
        transfer: crypto.randomUUID(),
        file,
        password,
        total,
      }));
    })();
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
    // 待つのは、いま動いている暗号の処理だけ。通信の返事は待たない。圏外だと返事は来ず、
    // 保管庫の鍵を握ったままになって、ログインし直しても開けなくなる。
    return (this.closing = this.queue.then(() => {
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
