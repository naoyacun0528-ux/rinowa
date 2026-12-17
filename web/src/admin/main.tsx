import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { initializeApp } from "firebase/app";
import {
  GoogleAuthProvider,
  browserSessionPersistence,
  connectAuthEmulator,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithPopup,
  setPersistence,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import config from "../firebase-config.json";
import "./style.css";

// アプリ本体とは別の名前にする。同じにすると、ここでログアウトしたときに /app/ まで出てしまう。
const auth = getAuth(initializeApp(config, "rinowa-admin"));
if (import.meta.env.VITE_FIREBASE_EMULATOR === "1")
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });

function google() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return provider;
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

async function call<T>(user: User, body: object): Promise<T> {
  const response = await fetch("/api/admin.php", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "XmlHttpRequest",
      Authorization: `Bearer ${await user.getIdToken()}`,
    },
    body: JSON.stringify(body),
  });
  const reply = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, String(reply.error || ""));
  return reply as T;
}

/** 消す操作などは、ログインから時間が経っていると断られる。その場で本人確認して、1度だけやり直す。 */
async function act(user: User, body: object) {
  try {
    await call(user, body);
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "reauth_required") throw error;
    await reauthenticateWithPopup(user, google());
    await user.getIdToken(true);
    await call(user, body);
  }
}

function explain(error: unknown) {
  if (error instanceof ApiError) {
    const messages: Record<string, string> = {
      forbidden: "このアカウントでは開けません。",
      confirm_mismatch: "メールアドレスが一致しません。",
      not_suspended: "先に利用停止してください。",
      no_account: "このアカウントはもうありません。",
      self: "自分のアカウントには使えません。",
      request_limit: "操作が続いています。少し待ってからやり直してください。",
    };
    return messages[error.code] || `できませんでした（${error.code || error.status}）。`;
  }
  const code = (error as { code?: string })?.code || "";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request")
    return "本人確認を中止しました。";
  if (code === "auth/user-mismatch") return "ログイン中と同じアカウントを選んでください。";
  return "通信できませんでした。もう一度お試しください。";
}

type Stats = {
  computedAt: number;
  users: { registered: number; active7: number; suspended: number };
  messages: { total: number; month: number; week: number; previousWeek: number; daily: number[] };
  hours: number[];
  calls: Record<"audio" | "video", { count: number; seconds: number }>;
  media: { month: number; total: number };
  devices: { android: number; web: number };
};
type Account = {
  uid: string;
  email: string;
  name: string;
  createdAt: number;
  disabled: boolean;
  self: boolean;
};

const number = (value: number) => value.toLocaleString("ja-JP");
function duration(seconds: number) {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}分` : `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

function Trend({ values }: { values: number[] }) {
  const top = Math.max(1, ...values);
  const x = (i: number) => (i / Math.max(1, values.length - 1)) * 600;
  const y = (v: number) => 92 - (v / top) * 84;
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  return (
    <>
      <svg className="trend" viewBox="0 0 600 96" preserveAspectRatio="none" role="img" aria-label={`直近30日のメッセージ数。最も多い日は${number(top)}件`}>
        <path d={`${line} L600 96 L0 96 Z`} fill="var(--blue-soft)" />
        <path d={line} fill="none" stroke="var(--blue)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="axis">
        <span>30日前</span>
        <span>今日</span>
      </div>
    </>
  );
}

function Share({ name, value, total }: { name: string; value: number; total: number }) {
  const percent = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className="share">
      <div>
        <span>{name}</span>
        <span>
          {number(value)}台 · {percent}%
        </span>
      </div>
      <div className="track">
        <i style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

function Usage({ user }: { user: User }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const load = useCallback(
    async (fresh: boolean) => {
      setBusy(true);
      setProblem("");
      try {
        setStats(await call<Stats>(user, { kind: "stats", fresh }));
      } catch (error) {
        setProblem(explain(error));
      } finally {
        setBusy(false);
      }
    },
    [user],
  );
  useEffect(() => {
    void load(false);
  }, [load]);
  if (!stats)
    return problem ? (
      <div className="stack">
        <div className="notice bad" role="alert">{problem}</div>
        <div><button onClick={() => void load(false)}>もう一度</button></div>
      </div>
    ) : (
      <p className="label" role="status">集計しています…</p>
    );
  const { messages, calls, users, devices } = stats;
  const change = messages.week - messages.previousWeek;
  const peak = Math.max(1, ...stats.hours);
  const deviceTotal = devices.android + devices.web;
  return (
    <div className="stack">
      {problem && <div className="notice bad" role="alert">{problem}</div>}
      <section className="card">
        <div className="label">この7日間に使った人</div>
        <div className="hero">
          <b>{number(users.active7)}</b>
          <span>人 / 登録 {number(users.registered)} 人{users.suspended > 0 && `（ほかに停止中 ${number(users.suspended)} 人）`}</span>
        </div>
      </section>
      <section className="card">
        <div className="hero">
          <span className="label">この7日間のメッセージ {number(messages.week)} 件</span>
          <span className={`chip ${change > 0 ? "up" : ""}`}>
            前の7日間より {change > 0 ? "+" : ""}{number(change)}
          </span>
        </div>
        <Trend values={messages.daily} />
      </section>
      <div className="tiles">
        <div className="tile">
          <span className="label">メッセージ</span>
          <strong>{number(messages.month)}</strong>
          <small>30日間 · 累計 {number(messages.total)}</small>
        </div>
        <div className="tile">
          <span className="label">音声通話</span>
          <strong>{duration(calls.audio.seconds)}</strong>
          <small>30日間 · 発信 {number(calls.audio.count)} 回</small>
        </div>
        <div className="tile">
          <span className="label">ビデオ通話</span>
          <strong>{duration(calls.video.seconds)}</strong>
          <small>30日間 · 発信 {number(calls.video.count)} 回</small>
        </div>
        <div className="tile">
          <span className="label">写真・動画</span>
          <strong>{number(stats.media.month)}</strong>
          <small>30日間 · 保存中 {number(stats.media.total)}</small>
        </div>
      </div>
      <div className="pair">
        <section className="card">
          <div className="label">使われる時間帯（30日間のメッセージ）</div>
          <div className="bars">
            {stats.hours.map((value, i) => (
              <i key={i} style={{ height: `${(value / peak) * 100}%` }} title={`${i * 3}〜${i * 3 + 3}時 ${number(value)}件`} />
            ))}
          </div>
          <div className="ticks">
            {stats.hours.map((_, i) => (
              <span key={i}>{i * 3}時</span>
            ))}
          </div>
        </section>
        <section className="card">
          <div className="label">使っている端末</div>
          <Share name="Android" value={devices.android} total={deviceTotal} />
          <Share name="Web" value={devices.web} total={deviceTotal} />
        </section>
      </div>
      <div className="foot">
        <span>
          {new Date(stats.computedAt * 1000).toLocaleString("ja-JP")} 時点。通話時間は、Android 0.26.0 と Web 3.4.0 以降で出た電話から数えます。
        </span>
        <button className="quiet" disabled={busy} onClick={() => void load(true)}>
          {busy ? "集計中…" : "更新"}
        </button>
      </div>
    </div>
  );
}

type Open = { uid: string; step: "suspend" | "detail" | "delete" };

function Person({ account, open, setOpen, run, busy }: { account: Account; open: Open | null; setOpen: (value: Open | null) => void; run: (body: object, done: string) => void; busy: boolean }) {
  const [typed, setTyped] = useState("");
  const step = open?.uid === account.uid ? open.step : null;
  const title = account.name || account.email || account.uid;
  const expected = account.email || account.uid;
  const toggle = (next: Open["step"]) => {
    setTyped("");
    setOpen(step === next ? null : { uid: account.uid, step: next });
  };
  return (
    <div className="person">
      <div className="row">
        <div className="who">
          <div>
            <strong>{title}</strong>
            {account.self && <span className="chip me">自分</span>}
            {account.disabled && <span className="chip stop">停止中</span>}
          </div>
          <div>
            {account.email || "メールアドレスなし"} · {new Date(account.createdAt * 1000).toLocaleDateString("ja-JP")} 登録
          </div>
        </div>
        {!account.self && !account.disabled && (
          <button disabled={busy} onClick={() => toggle("suspend")}>利用停止</button>
        )}
        {!account.self && account.disabled && (
          <>
            <button disabled={busy} onClick={() => run({ kind: "restore", uid: account.uid }, `${title} の停止を解除しました。`)}>解除</button>
            <button className="quiet" disabled={busy} aria-expanded={step === "detail" || step === "delete"} onClick={() => toggle("detail")}>詳細</button>
          </>
        )}
      </div>
      {step === "suspend" && (
        <div className="panel">
          <p>ログイン、送信、通話、通知を止めます。データは消えず、いつでも解除できます。</p>
          <div className="actions">
            <button onClick={() => setOpen(null)}>やめる</button>
            <button className="danger" disabled={busy} onClick={() => run({ kind: "suspend", uid: account.uid }, `${title} を利用停止にしました。`)}>停止する</button>
          </div>
        </div>
      )}
      {step === "detail" && (
        <div className="panel">
          <p>停止したままにしておくと、同じメールアドレスでは登録し直せません。</p>
          <div className="actions">
            <button className="danger" onClick={() => toggle("delete")}>アカウントを削除…</button>
          </div>
        </div>
      )}
      {step === "delete" && (
        <form
          className="panel"
          onSubmit={(event) => {
            event.preventDefault();
            run({ kind: "delete", uid: account.uid, confirm: typed }, `${title} のアカウントを削除しました。`);
          }}
        >
          <p>ログイン、名前、アイコン、端末の鍵、設定、招待コードが消え、すべてのトークから抜けます。相手の手元にある履歴は残ります。元には戻せません。</p>
          <label>
            確認のため <b>{expected}</b> と入力してください
            <input value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <div className="actions">
            <button type="button" onClick={() => setOpen(null)}>やめる</button>
            <button className="danger" disabled={busy || typed.trim().toLowerCase() !== expected.toLowerCase()}>完全に削除する</button>
          </div>
        </form>
      )}
    </div>
  );
}

function Accounts({ user }: { user: User }) {
  const [rows, setRows] = useState<Account[] | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);
  const [filter, setFilter] = useState("");
  const load = useCallback(async () => {
    try {
      setRows((await call<{ accounts: Account[] }>(user, { kind: "accounts" })).accounts);
    } catch (error) {
      setNotice({ text: explain(error), bad: true });
    }
  }, [user]);
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (body: object, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await act(user, body);
      setOpen(null);
      setNotice({ text: done, bad: false });
    } catch (error) {
      setNotice({ text: explain(error), bad: true });
    }
    // 途中まで進んで失敗することがあるので、成否によらず読み直す。
    await load();
    setBusy(false);
  };
  const needle = filter.trim().toLowerCase();
  const shown = rows?.filter((row) => !needle || `${row.name} ${row.email}`.toLowerCase().includes(needle));
  return (
    <div className="stack">
      {notice && <div className={`notice ${notice.bad ? "bad" : ""}`} role="status">{notice.text}</div>}
      {rows === null ? (
        !notice && <p className="label" role="status">読み込んでいます…</p>
      ) : (
        <>
          {rows.length > 6 && <input placeholder="名前かメールアドレスで探す" value={filter} onChange={(event) => setFilter(event.target.value)} />}
          {shown?.map((account) => (
            <Person key={account.uid} account={account} open={open} setOpen={setOpen} run={(body, done) => void run(body, done)} busy={busy} />
          ))}
        </>
      )}
    </div>
  );
}

function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [tab, setTab] = useState<"usage" | "accounts">("usage");
  const [problem, setProblem] = useState("");
  useEffect(() => onAuthStateChanged(auth, setUser), []);
  if (user === undefined) return null;
  if (!user)
    return (
      <div className="gate">
        <h1>Rinowa 管理</h1>
        <p>運営用のページです。</p>
        <div>
          <button
            className="primary"
            onClick={() => {
              setProblem("");
              // ポップアップは、押したその場で開かないとブラウザに止められる。
              signInWithPopup(auth, google()).catch((error) => setProblem(explain(error)));
              void setPersistence(auth, browserSessionPersistence);
            }}
          >
            Googleでログイン
          </button>
        </div>
        {problem && <p role="alert">{problem}</p>}
      </div>
    );
  return (
    <div className="shell">
      <header className="top">
        <h1>Rinowa 管理</h1>
        <button className="quiet" onClick={() => void signOut(auth)}>ログアウト</button>
      </header>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "usage"} onClick={() => setTab("usage")}>使用量</button>
        <button role="tab" aria-selected={tab === "accounts"} onClick={() => setTab("accounts")}>アカウント</button>
      </div>
      {tab === "usage" ? <Usage user={user} /> : <Accounts user={user} />}
    </div>
  );
}

await setPersistence(auth, browserSessionPersistence);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
