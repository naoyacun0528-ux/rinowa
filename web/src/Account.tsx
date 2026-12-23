import { BusyButton } from "./BusyButton";
import { friendlyMessage } from "./errorText";
import { feedbackAuthorHash, feedbackVoteHash } from "./feedbackIdentity";
import { DeviceSettings } from "./DeviceSettings";
import { useUpdateBlocker } from "./appCache";
import { AccountDeletion } from "./AccountDeletion";
import { beginDeletionProof } from "./accountReauthentication";
declare const __APP_VERSION__: string;
import { googleCredential, prepareGoogleLogin } from "./googleLogin";
import { NotificationSettings } from "./NotificationSettings";
import { CallPrivacySettings } from "./callPrivacy";
import { VersionSettings } from "./VersionSettings";
import { accountMenuPages, accountPageTitles, type AccountPage } from "./navigation";
import { BACKUP_PASSWORD_HINT, validBackupPassword } from "./backupPassword";
import { ThemeSettings } from "./ThemeSettings";
import { useEffect, useState } from "react";
import {
  GoogleAuthProvider,
  OAuthProvider,
  linkWithPopup,
  linkWithCredential,
  signOut,
  type User,
} from "firebase/auth";
import {
  Bytes,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { auth, db, stopLocalFirestore } from "./firebase";
import {
  retireAccount,
  prepareAccountErasure,
  cancelAccountErasure,
  eraseAccountStorage,
  checkErasureAvailable,
} from "./accountStorage";
import { WebCrypto } from "./crypto";
import { digest, imageBytes } from "./media";
import {
  connectDrive,
  prepareDriveAuthorization,
  listDrive,
  uploadDrive,
  downloadDrive,
  type DriveItem,
} from "./drive";
import {
  observeDestination,
  completeBackupSetup,
  type BackupDestination,
} from "./backupDestination";
import { ensureErasable, eraseAccountData } from "./accountRemoval";
import { disableNotifications } from "./notifications";
import { ProfilePhoto } from "./ProfilePhoto";
import { PhotoEditor } from "./PhotoEditor";
import {
  automaticBackup,
  backupSettings,
  createBackup,
  restoreBackup,
  saveBackupSettings,
} from "./automaticBackup";
import { settingsAfterManualSave, stoppedSettings } from "./backupPolicy";
import {
  driveSession,
  forgetDriveSession,
  renewDriveSession,
  disconnectDrive,
  deleteAllDrive,
} from "./drive";
import {
  accountMail,
  clientConfig,
  defaultClientConfig,
  authError,
} from "./accountSetup";

type Profile = {
  displayName: string;
  inviteCode?: string;
  statusMessage?: string;
};
type Chat = { id: string; members: string[] };
export function Account({
  user,
  profile,
  chats,
  engine,
  onProfile,
  onBack,
  onError,
  page,
  onPage: setPage,
  onHistoryRestored,
  requiredBackup = false,
}: {
  user: User;
  profile: Profile | null;
  chats: Chat[];
  engine: WebCrypto | null;
  onProfile: (profile: Profile) => void;
  onBack: () => void;
  onError: (error: string) => void;
  page: AccountPage;
  onPage: (page: AccountPage) => void;
  onHistoryRestored?: () => void;
  requiredBackup?: boolean;
}) {
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [loginConfig, setLoginConfig] = useState(defaultClientConfig),
    [providers, setProviders] = useState(
      user.providerData.map((value) => value.providerId),
    );
  useEffect(() => {
    void clientConfig().then(setLoginConfig);
    void prepareGoogleLogin().catch(() => {});
  }, []);
  async function addLogin(providerId: string) {
    try {
      const provider =
        providerId === "google.com"
          ? new GoogleAuthProvider()
          : new OAuthProvider(providerId);
      if (providerId === "apple.com") {
        provider.addScope("email");
        provider.addScope("name");
      }
      if (providerId === "oidc.line") {
        provider.addScope("openid");
        provider.addScope("profile");
      }
      if (providerId === "google.com")
        await linkWithCredential(user, await googleCredential());
      else await linkWithPopup(user, provider);
      await engine?.renewSession();
      setProviders(user.providerData.map((value) => value.providerId));
      onError("ログイン方法を追加しました");
    } catch (error) {
      onError(
        (error as { code?: string }).code === "auth/credential-already-in-use"
          ? "このログイン先は別のRinowaアカウントで使用されています。アカウントの統合はできません。"
          : authError(error),
      );
    }
  }
  const [automatic, setAutomatic] = useState(false),
    [stopped, setStopped] = useState(false),
    [savedAt, setSavedAt] = useState(0);
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void backupSettings(user.uid).then((value) => {
        if (alive) {
          setAutomatic(!!value?.enabled);
          setStopped(!!value?.stopped);
          setSavedAt(value?.lastSaved || 0);
        }
      });
    };
    refresh();
    window.addEventListener("rinowa-backup-settings", refresh);
    return () => {
      alive = false;
      window.removeEventListener("rinowa-backup-settings", refresh);
    };
  }, [user.uid]);
  const [driveConnection, setDriveConnection] = useState<{
      token: string;
      accountId: string;
    } | null>(driveSession(user.uid)),
    [driveItems, setDriveItems] = useState<DriveItem[]>([]);
  const [destination, setDestination] = useState<BackupDestination | null>(
      null,
    ),
    [driveReady, setDriveReady] = useState(false);
  const driveToken =
    driveConnection && driveConnection.accountId === destination?.accountId
      ? driveConnection.token
      : "";
  const [name, setName] = useState(profile?.displayName || ""),
    [status, setStatus] = useState(profile?.statusMessage || ""),
    [busy, setBusy] = useState(false),
    [leaving, setLeaving] = useState(false),
    [secret, setSecret] = useState(""),
    [secretAgain, setSecretAgain] = useState("");
  const [settings, setSettings] = useState({
      analyticsOptedOut: false,
      notificationShowsBody: true,
    }),
    [feedback, setFeedback] = useState<
      { id: string; title: string; body: string }[]
    >([]),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [category, setCategory] = useState("bug");
  useUpdateBlocker(busy || !!photoFile);
  useEffect(() => {
    setName(profile?.displayName || "");
    setStatus(profile?.statusMessage || "");
  }, [profile]);
  useEffect(
    () =>
      observeDestination(
        user.uid,
        (value) => {
          setDestination(value);
          // このトークンが使えるのは、共有している保存先と同じアカウントのときだけ。
        },
        (error) => onError(friendlyMessage(error)),
      ),
    [user.uid],
  );
  useEffect(() => {
    if (page !== "backup") return;
    let alive = true;
    void renewDriveSession(user)
      .then(async (value) => {
        if (alive && value) {
          setDriveConnection(value);
          const rows = await listDrive(value.token);
          if (alive) setDriveItems(rows);
        }
      })
      .catch(() => {});
    prepareDriveAuthorization()
      .then(() => {
        if (alive) setDriveReady(true);
      })
      .catch((error) => {
        if (alive) onError(friendlyMessage(error));
      });
    return () => {
      alive = false;
    };
  }, [page]);
  useEffect(
    () =>
      onSnapshot(doc(db, "users", user.uid, "settings", "app"), (snapshot) => {
        if (snapshot.exists())
          setSettings({
            analyticsOptedOut: !!snapshot.data().analyticsOptedOut,
            notificationShowsBody:
              snapshot.data().notificationShowsBody !== false,
          });
      }, (error) => onError(friendlyMessage(error))),
    [user.uid],
  );
  useEffect(() => {
    if (page !== "feedback") return;
    return onSnapshot(
      query(collection(db, "feedback"), orderBy("createdAt", "desc"), limit(200)),
      (result) =>
        setFeedback(
          result.docs.map((item) => ({
            id: item.id,
            title: item.data().title,
            body: item.data().body,
          })),
        ),
      (e) => onError(friendlyMessage(e)),
    );
  }, [page]);
  async function action(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
    } catch (e) {
      onError(friendlyMessage(e));
    } finally {
      setBusy(false);
      setLeaving(false);
    }
  }
  async function saveProfile() {
    if (!name.trim()) throw new Error("名前を入力してください");
    await updateDoc(doc(db, "users", user.uid), {
      displayName: name.trim().slice(0, 40),
      statusMessage: status.slice(0, 120),
      updatedAt: serverTimestamp(),
    });
    onProfile({
      ...profile,
      displayName: name.trim().slice(0, 40),
      statusMessage: status.slice(0, 120),
    });
    onBack();
  }
  async function exportBackup(toDrive = false) {
    if (!validBackupPassword(secret)) throw new Error(BACKUP_PASSWORD_HINT);
    if (secret !== secretAgain)
      throw new Error("バックアップパスワードが一致しません");
    if (!engine) throw new Error("暗号鍵を準備しています");
    const bytes = await createBackup(user.uid, chats, engine, secret);
    if (toDrive) {
      setDriveItems(await uploadDrive(driveToken, bytes, true));
      if (auth.currentUser?.uid !== user.uid)
        throw new Error("ログインし直してください");
      await saveBackupSettings(
        user.uid,
        settingsAfterManualSave(
          await backupSettings(user.uid),
          secret,
          Date.now(),
          engine.fingerprint().key,
        ),
      );
      await completeBackupSetup(user.uid, destination!.accountId);
      setSecret("");
      setSecretAgain("");
      onError("Googleドライブにバックアップしました");
      return;
    }
    const url = URL.createObjectURL(
      new Blob([bytes], { type: "application/octet-stream" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `rinowa-${new Date().toISOString().slice(0, 10)}.backup`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    setSecret("");
    setSecretAgain("");
  }
  async function restore(file: File) {
    if (file.size > 64 * 1024 * 1024)
      throw new Error("バックアップが大きすぎます");
    if (!engine) throw new Error("復元の準備をしています");
    const count = await restoreBackup(
      user.uid,
      engine,
      new Uint8Array(await file.arrayBuffer()),
      secret,
    );
    setSecret("");
    setSecretAgain("");
    onError(`${count}件をこのブラウザに復元しました。`);
    if (
      validBackupPassword(secret) &&
      driveToken &&
      !(await backupSettings(user.uid))?.stopped
    )
      await saveBackupSettings(user.uid, {
        password: secret,
        enabled: true,
        lastSaved: 0,
      });
    onHistoryRestored?.();
  }
  async function removeAccount(method: string, password: string, eraseDrive: boolean) {
    // 本人確認のポップアップは、タップの直後に開く。この前に await を置かない（Safari が止める）。
    const proof = beginDeletionProof(user, method, password);
    await checkErasureAvailable();
    try {
      await proof;
    } catch (error) {
      throw new Error(
        authError(error) ||
          "本人確認を中止しました。アカウントは削除されていません。",
      );
    }
    // 暗号の準備が無いと端末の記録を消せない。アカウントだけ先に消えると、もう誰にも消せなくなる。
    if (!engine)
      throw new Error("暗号の準備が終わっていません。少し待ってから、もう一度お試しください。アカウントは削除されていません。");
    // 本人確認をすると、証明から端末の印が消える。確認の証明は最後の削除のために控え、印を付け直して続ける。
    const fresh = await user.getIdToken();
    await ensureErasable(engine);
    await engine.renewSession();
    const live = auth.currentUser;
    if (live?.uid !== user.uid) throw new Error("ログインし直してください。アカウントは削除されていません。");
    if (eraseDrive) {
      // バックアップはログインが生きているうちにしか消せない。アカウントのデータより先に消す。
      try {
        const session = driveSession(user.uid) || (await renewDriveSession(live));
        if (!session) throw new Error("Googleドライブの許可を確認できません。");
        await deleteAllDrive(session.token);
      } catch (error) {
        throw new Error(
          `Googleドライブのバックアップを削除できませんでした。アカウントは削除していません。${friendlyMessage(error, "")}`,
        );
      }
    }
    // 失敗しうる外部との手続きは、データに触る前に済ませる。
    await disconnectDrive(live);
    await disableNotifications(user.uid);
    await saveBackupSettings(user.uid, null);
    try {
      await eraseAccountData(live, profile?.inviteCode);
      prepareAccountErasure(user.uid);
      await engine.deleteAccount(fresh);
      // アカウントはもう無い。通信できなくても、手元のログインは終わる。
      await signOut(auth);
    } catch (error) {
      cancelAccountErasure(user.uid);
      // 端末の記録だけ先に消えていると、このあと誰からも届かない。登録し直しておく。
      void engine.restorePublished().catch(() => {});
      throw new Error(
        `アカウントの削除が途中で止まりました。もう一度お試しください。${friendlyMessage(error, "")}`,
      );
    }
    await retireAccount(user.uid);
    forgetDriveSession(user.uid);
    await engine.close();
    await stopLocalFirestore();
    await eraseAccountStorage(user.uid);
    location.replace(import.meta.env.BASE_URL);
  }
  if (page === "version") return <VersionSettings onBack={onBack} />;
  return (
    <section className="detail-page">
      {photoFile && (
        <PhotoEditor
          file={photoFile}
          title="プロフィール写真"
          square
          confirmLabel="保存"
          onClose={() => setPhotoFile(null)}
          onConfirm={async (edited) => {
            const image = await imageBytes(edited, 1024, 0.88, 100 * 1024, 0.4);
            await setDoc(doc(db, "users", user.uid, "public", "photo"), {
              bytes: Bytes.fromUint8Array(image.bytes),
              updatedAt: serverTimestamp(),
            });
            await updateDoc(doc(db, "users", user.uid), {
              photoHash: await digest(image.bytes),
              updatedAt: serverTimestamp(),
            });
            setPhotoFile(null);
          }}
        />
      )}
      {!requiredBackup && (
        <button className="back" aria-label="戻る" onClick={onBack}>
          ← 戻る
        </button>
      )}
      <h1>{accountPageTitles[page]}</h1>
      {page === "account" ? (
        <>
          <div className="profile-card">
            <span className="avatar">
              <ProfilePhoto uid={user.uid} name={profile?.displayName || "R"} />
            </span>
            <strong>{profile?.displayName || "読み込み中"}</strong>
            <small>{user.email}</small>
          </div>
          <div className="info-card">
            <span>招待コード</span>
            <strong>
              {profile?.inviteCode
                ? `${profile.inviteCode.slice(0, 4)}-${profile.inviteCode.slice(4)}`
                : "準備中"}
            </strong>
            <button
              onClick={() =>
                action(async () => {
                  if (!profile?.inviteCode) return;
                  try {
                    await navigator.clipboard.writeText(profile.inviteCode);
                  } catch {
                    throw new Error("コピーできませんでした。コードを長押しして選んでください");
                  }
                  onError("招待コードをコピーしました");
                })
              }
            >
              コピー
            </button>
          </div>
          {!user.emailVerified && (
            <button
              className="row-button"
              onClick={() =>
                action(async () => {
                  await accountMail(user, "verify");
                  onError("確認メールを送信しました");
                })
              }
            >
              メールアドレスを確認
            </button>
          )}
          {accountMenuPages.map((value) => (
            <button
              className="row-button"
              key={value}
              onClick={() => setPage(value)}
            >
              {accountPageTitles[value]} <span>›</span>
            </button>
          ))}
          <BusyButton
            className="row-button danger"
            busy={leaving}
            busyLabel="サインアウトしています…"
            disabled={busy}
            onClick={() =>
              action(async () => {
                setLeaving(true);
                // 通知の解除や保存の失敗で、サインアウトを止めない。
                await disableNotifications(
                  user.uid,
                  engine ? (id) => engine.unregisterPush(id) : undefined,
                ).catch(() => {});
                await saveBackupSettings(user.uid, null).catch(() => {});
                forgetDriveSession(user.uid);
                await signOut(auth);
              })
            }
          >
            サインアウト
          </BusyButton>
          <small className="app-version">Web {__APP_VERSION__}</small>
        </>
      ) : page === "profile" ? (
        <>
          <label className="field-label">
            名前
            <input
              className="field"
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field-label">
            ステータスメッセージ
            <textarea
              className="field"
              maxLength={120}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            />
          </label>
          <label className="row-button">
            プロフィール写真
            <input
              type="file"
              accept="image/*"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) setPhotoFile(file);
              }}
            />
          </label>
          <button
            className="primary wide"
            disabled={busy}
            onClick={() => action(saveProfile)}
          >
            保存
          </button>
        </>
      ) : page === "appearance" ? (
        <ThemeSettings />
      ) : page === "login" ? (
        <>
          <p>
            今のアカウントに別のログイン方法を追加できます。会話と招待コードはそのまま使えます。
          </p>
          {[
            ["google.com", "Google", true],
            ["apple.com", "Apple", loginConfig.appleLogin],
            ["oidc.line", "LINE", loginConfig.lineLogin],
          ].map(
            ([id, name, offered]) =>
              offered && (
                <button
                  className={
                    id === "google.com" ? "google-button" : "row-button"
                  }
                  key={String(id)}
                  disabled={busy || providers.includes(String(id))}
                  onClick={() => action(() => addLogin(String(id)))}
                >
                  {id === "google.com" && (
                    <img
                      src={`${import.meta.env.BASE_URL}google-g.png`}
                      width="20"
                      height="20"
                      alt=""
                    />
                  )}
                  {String(name)}
                  {providers.includes(String(id))
                    ? "：追加済み"
                    : "でのログインを追加"}
                </button>
              ),
          )}
        </>
      ) : page === "devices" ? (
        <DeviceSettings engine={engine} onError={onError} />
      ) : page === "notifications" ? (
        <NotificationSettings
          uid={user.uid}
          showBody={settings.notificationShowsBody}
          onUnregisterPush={engine ? (id) => engine.unregisterPush(id) : undefined}
        />
      ) : page === "privacy" ? (
        <>
          <CallPrivacySettings />
          <p>
            会話は端末で暗号化して送信します。フィードバックは開発者に公開されます。
          </p>
          <label className="row-button">
            利用状況の送信をしない
            <input
              type="checkbox"
              checked={settings.analyticsOptedOut}
              onChange={(e) => {
                const value = e.target.checked;
                void action(async () => {
                  await setDoc(
                    doc(db, "users", user.uid, "settings", "app"),
                    { analyticsOptedOut: value, updatedAt: serverTimestamp() },
                    { merge: true },
                  );
                });
              }}
            />
          </label>
        </>
      ) : page === "backup" ? (
        <>
          <div className="history-guide">
            <h2>大切なやり取りを保存</h2>
            <p>
              端末をなくしたときやデータが消えたときに備え、Googleドライブへ保存します。写真・動画は保存先に残っているものを復元できます。
            </p>
          </div>
          <div className="backup-destination">
            <strong>保存先: Googleドライブ</strong>
            {destination ? (
              <>
                <p>{destination.email}</p>
                <p>
                  {driveToken
                    ? "このブラウザでも使用できます"
                    : "このアカウントに設定済みです。このブラウザで使用するにはGoogleの許可を確認してください。"}
                </p>
              </>
            ) : (
              <p>
                接続済みのAndroid版を最新版に更新して開くと、保存先がここにも表示されます。新しく接続する場合は下のボタンを使ってください。
              </p>
            )}
          </div>
          <p>
            バックアップパスワードで暗号化して保存します。ログイン用のパスワードとは別です。復元には作成時のパスワードが必要です。
          </p>
          <label className="field-label">
            バックアップパスワード
            <input
              className="field"
              type="password"
              autoComplete="new-password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </label>
          <p>
            {BACKUP_PASSWORD_HINT}
            以前に作ったバックアップの復元には、以前の暗証番号も使えます。
          </p>
          <label className="field-label">
            バックアップパスワード（確認・作成時のみ）
            <input
              className="field"
              type="password"
              autoComplete="new-password"
              value={secretAgain}
              onChange={(e) => setSecretAgain(e.target.value)}
            />
          </label>
          {!requiredBackup && (
            <button
              className="primary wide"
              disabled={
                busy ||
                !engine ||
                !validBackupPassword(secret) ||
                secret !== secretAgain
              }
              onClick={() => action(() => exportBackup())}
            >
              バックアップを保存
            </button>
          )}
          <button
            className="primary wide setup-primary"
            disabled={busy || !driveReady}
            onClick={() =>
              action(async () => {
                const connection = await connectDrive(user, destination);
                setDriveConnection(connection);
                setDriveItems(await listDrive(connection.token));
              })
            }
          >
            {!driveReady
              ? "Googleの接続画面を準備しています"
              : destination
                ? "保存先のGoogleドライブを使用する"
                : "Googleドライブに接続"}
          </button>
          {driveToken && (
            <>
              <div className="backup-auto">
                <strong>
                  自動バックアップ:{" "}
                  {automatic && savedAt
                    ? "有効"
                    : stopped
                      ? "停止中"
                      : "保存未完了"}
                </strong>
                <p>
                  {savedAt
                    ? `最終保存: ${new Date(savedAt).toLocaleString("ja-JP")}`
                    : "最初に復元用のパスワードを設定してください。"}
                </p>
                <p>
                  Rinowaを開いている間、定期的に保存します。データが消えた後の復元には、このパスワードが必要です。
                </p>
                {!requiredBackup && (
                  <button
                    className="row-button"
                    disabled={
                      busy ||
                      !engine ||
                      (!automatic &&
                        (!validBackupPassword(secret) ||
                          secret !== secretAgain))
                    }
                    onClick={() =>
                      action(async () => {
                        if (automatic) {
                          // 止めたことを覚える。以後の手動保存で勝手に自動へ戻さない。
                          await saveBackupSettings(
                            user.uid,
                            stoppedSettings(await backupSettings(user.uid)),
                          );
                          return;
                        }
                        if (!engine) throw new Error("復元の準備をしています");
                        await saveBackupSettings(user.uid, {
                          password: secret,
                          enabled: true,
                          lastSaved: 0,
                        });
                        await automaticBackup(
                          user.uid,
                          chats,
                          engine,
                          driveToken,
                          true,
                        );
                        setSecret("");
                        setSecretAgain("");
                      })
                    }
                  >
                    {automatic
                      ? "自動バックアップを停止"
                      : stopped
                        ? "自動バックアップを再開"
                        : "自動バックアップを設定"}
                  </button>
                )}
              </div>
              {!requiredBackup && (
                <button
                  className="row-button"
                  disabled={busy}
                  onClick={() =>
                    action(async () => {
                      await disconnectDrive(user);
                      await saveBackupSettings(user.uid, null);
                      setDriveConnection(null);
                      setDriveItems([]);
                    })
                  }
                >
                  WebのGoogleドライブ接続を解除
                </button>
              )}
              <button
                className="primary wide"
                disabled={
                  busy ||
                  !engine ||
                  !validBackupPassword(secret) ||
                  secret !== secretAgain
                }
                onClick={() => action(() => exportBackup(true))}
              >
                {busy
                  ? "保存と確認をしています…"
                  : requiredBackup
                    ? "保存してチャットを始める"
                    : "Googleドライブに保存"}
              </button>
              {driveItems.map((item) => (
                <button
                  className="row-button"
                  key={item.id}
                  disabled={busy || !secret}
                  onClick={() =>
                    action(async () => {
                      const bytes = await downloadDrive(driveToken, item.id);
                      await restore(new File([bytes], item.name));
                    })
                  }
                >
                  {new Date(item.modifiedTime).toLocaleString("ja-JP")}{" "}
                  のバックアップから復元
                </button>
              ))}
            </>
          )}
          <label className="row-button">
            ファイルから復元
            <input
              type="file"
              accept=".backup"
              disabled={busy || !secret}
              onChange={(e) => {
                const file = e.target.files?.[0];
                // 空に戻しておかないと、同じファイルを選び直しても何も起きない。
                e.target.value = "";
                if (file) action(() => restore(file));
              }}
            />
          </label>
        </>
      ) : page === "feedback" ? (
        <>
          <p>ここに投稿した内容は、利用者と開発者に公開されます。</p>
          <select
            className="field"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="bug">不具合</option>
            <option value="feature">機能の提案</option>
            <option value="ui">画面について</option>
            <option value="other">その他</option>
          </select>
          <label className="field-label">
            タイトル
            <input
              className="field"
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="field-label">
            内容
            <textarea
              className="field"
              maxLength={4000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          <button
            className="primary wide"
            disabled={busy || !title.trim() || !body.trim()}
            onClick={() =>
              action(async () => {
                // 投稿 ID ごとに匿名ハッシュを作り、生の uid を公開一覧へ載せない。
                const reference = doc(collection(db, "feedback"));
                await setDoc(reference, {
                  authorHash: await feedbackAuthorHash(reference.id, user.uid),
                  title: title.trim(),
                  body: body.trim(),
                  category,
                  createdAt: serverTimestamp(),
                });
                setTitle("");
                setBody("");
              })
            }
          >
            投稿
          </button>
          {feedback.map((item) => (
            <article className="info-card feedback-card" key={item.id}>
              <strong>{item.title}</strong>
              <p>{item.body}</p>
              <button
                onClick={() =>
                  action(async () => {
                    const voteKey = await feedbackVoteHash(item.id, user.uid);
                    const reference = doc(
                      db,
                      "feedback",
                      item.id,
                      "votes",
                      voteKey,
                    );
                    if ((await getDoc(reference)).exists()) {
                      await deleteDoc(reference);
                      return;
                    }
                    // 移行前に生の uid で入れた票があれば、そちらを取り消す。
                    const legacy = doc(db, "feedback", item.id, "votes", user.uid);
                    if ((await getDoc(legacy)).exists()) {
                      await deleteDoc(legacy);
                      return;
                    }
                    await setDoc(reference, { createdAt: serverTimestamp() });
                  })
                }
              >
                賛成 / 取り消す
              </button>
            </article>
          ))}
        </>
      ) : (
        <AccountDeletion
          key={user.uid}
          user={user}
          busy={busy}
          driveEmail={destination?.email ?? null}
          onDelete={(method, password, eraseDrive) =>
            void action(() => removeAccount(method, password, eraseDrive))
          }
        />
      )}
    </section>
  );
}
