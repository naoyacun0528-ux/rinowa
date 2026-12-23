import React, {
  useCallback, useEffect, useMemo, useRef, useState } from "react";
import { observeCursorPages, type PageState } from "./cursorPages";
import { createRoot } from "react-dom/client";
import { signOut } from "firebase/auth";
import {
  addDoc,
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocFromCache,
  serverTimestamp,
  updateDoc,
  deleteField,
} from "firebase/firestore";
import {
  ArrowLeft,
  ArrowDown,
  LockKeyhole,
  MessageCircle,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  UserRound,
  Users,
  X,
  Sticker,
} from "lucide-react";
import { auth, db } from "./firebase";
import { WebCrypto } from "./crypto";
import { type Envelope } from "./MessageBody";
import { base64, deleteMedia, imageBytes, uploadMedia } from "./media";
import { Account } from "./Account";
import { Safety } from "./Safety";
import { Stickers } from "./Stickers";
import { Calls } from "./Calls";
import { GettingStarted } from "./GettingStarted";
import { Avatar } from "./Avatar";
import { PeerProfile } from "./PeerProfile";
import { PhotoEditor } from "./PhotoEditor";
import { ChatMessage } from "./ChatMessage";
import { SyncingPreview, ThreadSync, awaitingText } from "./ThreadSync";
import { loadHiddenBefore, saveHiddenBefore } from "./hiddenUnreadable";
import { SendButton } from "./SendButton";
import { formatDay, formatTime, formatListTime, dayKey } from "./format";
import { BrandMark } from "./BrandMark";
import { StartupSplash } from "./StartupSplash";
import { SuspendedScreen, useSuspended } from "./Suspension";
import { loadOutbox, type OutgoingMessage } from "./outbox";
import { resumable, SendQueue } from "./sendQueue";
import { BrokenScreen, ErrorBoundary } from "./ErrorBoundary";
import { AuthScreen, VerifyEmail, EmailAction } from "./AuthScreen";
import { useAuthorizedAccount } from "./useAuthorizedAccount";
import { accountMail, clientConfig, defaultClientConfig } from "./accountSetup";
import "./style.css";
import "./theme";
import { useUpdateBlocker } from "./appCache";
import { useNavigation } from "./navigation";
import { useBackupSetupReady } from "./recoveryReady";
import { BackupSetup } from "./BackupSetup";
import { replyPreview } from "./replyPreview";
import {
  retractMessage,
  confirmViewedRetraction,
  loadViewed,
  saveViewed,
} from "./retractMessage";
import { useChatPreviews } from "./chatPreviews";
import { useMessageScroll } from "./messageScroll";
import { SearchPanel } from "./SearchPanel";
import { MarkedQuery, type SearchMark } from "./SearchMark";
import { VersionSettings } from "./VersionSettings";
import { RECENT_THREAD_MESSAGES } from "./cachePolicy";
import {
  displayError,
  ensureProfile,
  invitation,
  people,
  sameGroup,
  type Chat,
  type Message,
  type Profile,
} from "./appModel";
import { watchThread, type ReadBoundary } from "./threadWatcher";
import { watchChatList } from "./chatListWatcher";
import { useBackgroundSync } from "./useBackgroundSync";
import { visibleThread } from "./visibleThread";

import { DeviceVerificationPage } from "./DeviceVerificationPage";

function App() {
  const session = useAuthorizedAccount();
  const authUser = session.account,
    user = session.user,
    // 端末の確認が済み、Firestore を読み書きできるログイン。
    member = session.member;
  const suspended = useSuspended(authUser?.uid);
  const [config, setConfig] = useState(defaultClientConfig);
  const [emailAction, setEmailAction] = useState(
    new URLSearchParams(location.search).get("mode") === "verifyEmail",
  );
  useEffect(() => {
    void clientConfig().then(setConfig);
  }, []);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [storagePaused, setStoragePaused] = useState(false);
  const [chatPages, setChatPages] = useState<PageState>({
    loading: true,
    more: false,
    error: false,
  });
  const [chatOwnerReady, setChatOwnerReady] = useState<string | null>(null);
  const chatPager = useRef<ReturnType<typeof observeCursorPages> | null>(null);
  const [cryptoEngine, setCryptoEngine] = useState<WebCrypto | null>(null);
  // 新しい端末は、メールの認証コードを確認するまでここに留まり、アプリには入れない。
  const [gateEngine, setGateEngine] = useState<WebCrypto | null>(null);
  const admitRef = useRef<((engine: WebCrypto) => void) | null>(null);
  const recoveryReady = useBackupSetupReady(member?.uid, cryptoEngine);
  const [finishedSetupOwner, setFinishedSetupOwner] = useState<string | null>(
    null,
  );
  const completeSetup = () => {
    if (!user) return;
    try {
      localStorage.setItem(`rinowa-setup-step:${user.uid}`, "done");
    } catch {
      /* 今のログインのまま続けられる。 */
    }
    setFinishedSetupOwner(user.uid);
  };
  const [chats, setChats] = useState<Chat[]>([]);
  const chatPreviews = useChatPreviews(user?.uid, chats, cryptoEngine);
  useBackgroundSync(user, cryptoEngine, chats);
  const {
    screen,
    navigate,
    back,
    setStickers: setShowStickers,
    backFromChat,
  } = useNavigation(authUser === undefined ? undefined : authUser?.uid || null);
  const [openedChat, setOpenedChat] = useState<Chat | null>(null);
  const current =
    chats.find((chat) => chat.id === screen.conversation) ||
    (openedChat?.id === screen.conversation ? openedChat : null);
  const page = screen.page,
    accountPage = screen.account;
  const showStickers = page === "chats" && !!current && !!screen.stickers;
  function openChat(chat: Chat) {
    setSearchMark(null);
    if (screen.conversation !== chat.id) {
      entryReadBaseline.current = null;
      setEntryRead(null);
    }
    setOpenedChat(chat);
    navigate({ page: "chats", conversation: chat.id, account: "account" });
  }
  function openPage(page: typeof screen.page) {
    navigate({ ...screen, page, account: "account", stickers: false });
  }
  function goBack() {
    back({
      page:
        page === "account" && accountPage !== "account" ? "account" : "chats",
      conversation: screen.conversation,
      account: "account",
    });
  }
  const entryReadBaseline = useRef<ReadBoundary | null>(null);
  const [entryRead, setEntryRead] = useState<{
    conversation: string;
    through: number;
    openedAt: number;
  } | null>(null);
  const [messageView, setMessageView] = useState<{
    conversation: string;
    rows: Message[];
  } | null>(null);
  const messages =
    messageView && messageView.conversation === current?.id
      ? messageView.rows
      : [];
  const viewedIds = useMemo(
    () =>
      user && current ? loadViewed(user.uid, current.id) : new Set<string>(),
    [user?.uid, current?.id],
  );
  const confirmingRetractions = useMemo(
    () => new Set<string>(),
    [user?.uid, current?.id],
  );
  useEffect(() => {
    if (
      !user ||
      !current ||
      page !== "chats" ||
      document.visibilityState !== "visible"
    )
      return;
    let changed = false;
    for (const row of messages) {
      if (
        !row.retracted &&
        !row.localWrite &&
        (row.content || row.kind === "text") &&
        !viewedIds.has(row.id)
      ) {
        viewedIds.add(row.id);
        changed = true;
      }
      if (
        row.retracted &&
        row.senderId !== user.uid &&
        row.retractedSeenBy &&
        !row.retractedSeenBy.includes(user.uid) &&
        viewedIds.has(row.id) &&
        !confirmingRetractions.has(row.id)
      ) {
        confirmingRetractions.add(row.id);
        void confirmViewedRetraction(db, current.id, row.id, user.uid).catch(
          () => confirmingRetractions.delete(row.id),
        );
      }
    }
    if (changed) saveViewed(user.uid, current.id, viewedIds);
  }, [
    messages,
    user?.uid,
    current?.id,
    page,
    viewedIds,
    confirmingRetractions,
  ]);
  const [outbox, setOutbox] = useState<OutgoingMessage[]>([]);
  const activeOwner = useRef<string | undefined>(undefined);
  const decrypted = useRef(
    new Map<string, { ciphertext: string; content: Envelope }>(),
  );
  const animationStart = useRef(Date.now());
  useEffect(() => {
    animationStart.current = Date.now();
  }, [current?.id]);
  const [draft, setDraft] = useState("");
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMark, setSearchMark] = useState<SearchMark | null>(null);
  const searchScrolled = useRef<SearchMark | null>(null);
  const [peerProfile, setPeerProfile] = useState<{
    uid: string;
    name: string;
  } | null>(null);
  useEffect(() => setPeerProfile(null), [user?.uid, current?.id]);
  const [inviteInput, setInviteInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [peerNames, setPeerNames] = useState<Record<string, string>>({});
  const [reactionTarget, setReactionTarget] = useState<string | null>(null);
  const [readView, setReadView] = useState<{
    conversation: string;
    values: Record<string, number>;
  } | null>(null);
  const reads =
    readView && readView.conversation === current?.id ? readView.values : {};
  const [groupMode, setGroupMode] = useState(false),
    [groupTitle, setGroupTitle] = useState("");
  const [reply, setReply] = useState<Message | null>(null),
    [messageLimit, setMessageLimit] = useState(RECENT_THREAD_MESSAGES);
  const { followMessages, attachList, showLatest, jumpToLatest } =
    useMessageScroll(current?.id);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [mediaProgress, setMediaProgress] = useState<{
    label: string;
    percent: number;
  } | null>(null);
  const mediaAbort = useRef<AbortController | null>(null);
  useUpdateBlocker(
    busy ||
      !!photoFile ||
      !!mediaProgress ||
      outbox.some((row) => !row.acknowledgedAt && row.delivery === "sending"),
  );
  useEffect(() => () => mediaAbort.current?.abort(), []);
  useEffect(() => {
    mediaAbort.current?.abort();
    setPhotoFile(null);
  }, [current?.id, user?.uid]);

  useEffect(() => {
    if (user) void accountMail(user, "complete").catch(() => {});
  }, [user?.uid]);
  useEffect(() => {
    activeOwner.current = user?.uid;
    setError("");
    setOutbox([]);
    decrypted.current.clear();
    setOpenedChat(null);
    setMessageView(null);
    setReadView(null);
    if (!user) return;
    let alive = true;
    loadOutbox(user.uid)
      .then((rows) => {
        // 書いたばかりのものは続きから送る（下の resume）。古いものは、押されるまで送らない。
        if (alive)
          setOutbox((previous) => [
            ...rows
              .filter((row) => !previous.some((item) => item.id === row.id))
              .map((row) => ({ ...row, delivery: resumable(row) ? "sending" : "failed" }) as OutgoingMessage),
            ...previous,
          ]);
      })
      .catch(() => {
        if (alive) setError("送信待ちのメッセージを読み込めませんでした");
      });
    return () => {
      alive = false;
    };
  }, [user?.uid]);
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("conversation");
    if (id) {
      const chat = chats.find((chat) => chat.id === id);
      if (chat) {
        history.replaceState(history.state, "", location.pathname);
        openChat(chat);
      }
    }
    const open = (event: MessageEvent) => {
      if (event.data?.type === "rinowa-push") {
        window.dispatchEvent(new Event("rinowa-push-received"));
        return;
      }
      const chat = chats.find((chat) => chat.id === event.data?.conversationId);
      if (chat) {
        openChat(chat);
      }
    };
    navigator.serviceWorker?.addEventListener("message", open);
    return () => navigator.serviceWorker?.removeEventListener("message", open);
  }, [chats]);
  // 書きかけの文は会話ごとに残す。別の会話を見て戻っただけで消さない。
  const drafts = useRef(new Map<string, string>());
  const draftNow = useRef("");
  draftNow.current = draft;
  useEffect(() => {
    const id = current?.id;
    setDraft((id && drafts.current.get(id)) || "");
    return () => {
      if (id) drafts.current.set(id, draftNow.current);
    };
  }, [current?.id]);
  useEffect(() => () => drafts.current.clear(), [user?.uid]);
  useEffect(() => {
    setReply(null);
    setReactionTarget(null);
    setMessageLimit(RECENT_THREAD_MESSAGES);
    followMessages.current = true;
  }, [current?.id]);
  const localMessages = outbox.filter(
    (row) => row.owner === user?.uid && row.conversation === current?.id,
  );
  const threadMessages = visibleThread(messages, localMessages, user?.uid, viewedIds);
  const [hidden, setHidden] = useState({ owner: "", before: 0 });
  const hiddenBefore = !user
    ? 0
    : hidden.owner === user.uid
      ? hidden.before
      : loadHiddenBefore(user.uid);
  const undecrypted = threadMessages.filter(awaitingText);
  const waitingMessages = undecrypted.filter(
    (row) => !(row.sentAt > 0 && row.sentAt < hiddenBefore),
  );
  const visibleMessages = undecrypted.length
    ? threadMessages.filter((row) => !awaitingText(row))
    : threadMessages;
  // 読み足した分が消した行ばかりだと、押しても何も起きないように見える。読める行が出るまで続ける。
  const [seekingFrom, setSeekingFrom] = useState<number | null>(null);
  useEffect(() => setSeekingFrom(null), [current?.id]);
  useEffect(() => {
    if (seekingFrom === null) return;
    if (visibleMessages.length > seekingFrom) return setSeekingFrom(null);
    const timer = setTimeout(() => {
      if (threadMessages.length >= messageLimit)
        setMessageLimit(messageLimit + RECENT_THREAD_MESSAGES);
      else setSeekingFrom(null);
    }, 2500);
    return () => clearTimeout(timer);
  }, [seekingFrom, visibleMessages.length, threadMessages.length, messageLimit]);
  const hideUnreadable = () => {
    if (!user) return;
    // 端末の時計が遅れていても、いま見えている行は必ず含める。
    const before = waitingMessages.reduce(
      (at, row) => Math.max(at, row.sentAt + 1),
      Date.now(),
    );
    try {
      saveHiddenBefore(user.uid, before);
    } catch {
      setError("この設定を保存できませんでした");
    }
    setHidden({ owner: user.uid, before });
  };
  const firstUnreadId =
    entryRead && entryRead.conversation === current?.id
      ? visibleMessages.find(
          (row) =>
            row.senderId !== user?.uid &&
            !row.retracted &&
            row.sentAt > entryRead.through &&
            row.sentAt <= entryRead.openedAt,
        )?.id
      : undefined;
  useEffect(() => {
    if (!user) {
      setProfile(null);
      setCryptoEngine(null);
      setGateEngine(null);
      setChats([]);
      return;
    }
    let alive = true;
    let opened: WebCrypto | undefined;
    let stopRevocation: (() => void) | undefined;
    const admit = (engine: WebCrypto) => {
      setGateEngine(null);
      setCryptoEngine(engine);
      // 保存期限の対象から外してもらう。外れないと、しばらく使わない間にブラウザが鍵ごと消し、
      // 履歴を読めない「新しい端末」に戻る。Firefox は許可を尋ねる画面が出るので頼まない。
      if (!/firefox/i.test(navigator.userAgent))
        void navigator.storage?.persist?.().catch(() => {});
      // 別の端末から取り消されたら、読み込み直してメールの確認に戻す。
      stopRevocation?.();
      stopRevocation = engine.watchRevocation(() => location.reload());
      void engine.startHistorySync().catch(() => {
        /* 裏での履歴の受け渡しは、会話を止めずにやり直す。 */
      });
    };
    admitRef.current = admit;
    const busy = "別のタブでRinowaを開いています。そのタブを閉じると、ここで続けられます。";
    WebCrypto.open(user.uid, () => {
      if (alive) setError(busy);
    })
      .then(async (engine) => {
        opened = engine;
        if (!alive) {
          engine.close();
          return;
        }
        setError((previous) => (previous === busy ? "" : previous));
        // 確認済みの端末だけがアプリに入れる。
        await engine.ensureTrusted();
        if (!alive) return;
        if (engine.trustState === "trusted") admit(engine);
        else setGateEngine(engine);
      })
      .catch((e) => {
        if (alive) setError(`暗号鍵を準備できません: ${displayError(e)}`);
      });
    return () => {
      alive = false;
      stopRevocation?.();
      opened?.close();
    };
  }, [user?.uid]);

  useEffect(() => {
    setProfile(null);
    if (!member) return;
    let alive = true;
    // サーバーの返事を待たず、保存済みのプロフィールをすぐ描く。
    void getDocFromCache(people(member.uid))
      .then((item) => {
        if (alive && item.exists()) setProfile(item.data() as Profile);
      })
      .catch(() => {})
      .finally(() => {
        if (alive)
          void ensureProfile(member)
            .then((p) => {
              if (alive) setProfile(p);
            })
            .catch((e) => {
              if (alive) setError(displayError(e));
            });
      });
    return () => {
      alive = false;
    };
  }, [member?.uid]);

  useEffect(() => {
    if (!member) return;
    return watchChatList({
      user: member,
      chatPager,
      setPeerNames,
      setChats,
      setChatOwnerReady,
      setChatPages,
      setError,
    });
  }, [member?.uid]);

  useEffect(() => {
    if (!current || !user) {
      setMessageView(null);
      return;
    }
    return watchThread({
      current,
      user,
      cryptoEngine,
      messageLimit,
      page,
      entryReadBaseline,
      decrypted,
      activeOwner,
      setMessageView,
      setReadView,
      setEntryRead,
      setOutbox,
      setError,
    });
  }, [current?.id, user?.uid, cryptoEngine, messageLimit, page, recoveryReady]);

  // 空文字は「名前を読み込み中」。退会した人はメンバーから外れているので、相手がいないことで分かる。
  const chatName = useCallback(
    (chat: Chat) => {
      if (chat.type === "group") return chat.title || "グループ";
      const peer = chat.members.find((id) => id !== user?.uid);
      if (!peer) return "退会したユーザー";
      return peerNames[peer] || "";
    },
    [peerNames, user?.uid],
  );
  // 検索から開いたときは、その行まで連れていく。古ければ、出てくるまで前を読み足す。
  const markedLoaded =
    !!searchMark && visibleMessages.some((row) => row.id === searchMark.id);
  useEffect(() => {
    if (!searchMark || searchMark.conversation !== current?.id) return;
    if (searchScrolled.current === searchMark) return;
    if (!markedLoaded) {
      if (threadMessages.length >= messageLimit)
        setMessageLimit(messageLimit + RECENT_THREAD_MESSAGES);
      return;
    }
    searchScrolled.current = searchMark;
    const show = () => {
      followMessages.current = false;
      document
        .querySelector(`[data-message-id="${CSS.escape(searchMark.id)}"]`)
        ?.scrollIntoView({ block: "center" });
    };
    const frame = requestAnimationFrame(show);
    // 写真などの高さが決まったあとに、もう一度合わせる。
    const timer = setTimeout(show, 400);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [searchMark, current?.id, markedLoaded, threadMessages.length, messageLimit]);

  async function createConversation() {
    if (!user || busy) return;
    setBusy(true);
    setError("");
    try {
      const code = invitation(inviteInput);
      if (groupMode) {
        if (!groupTitle.trim()) throw new Error("グループ名を入力してください");
        const codes = inviteInput
          .split(/[\s,、]+/)
          .map(invitation)
          .filter(Boolean);
        if (!codes.length || codes.some((code) => code.length !== 8))
          throw new Error("参加者の招待コードを入力してください");
        const members = [user.uid];
        for (const code of codes) {
          const invite = await getDoc(doc(db, "inviteCodes", code));
          if (!invite.exists())
            throw new Error(`招待コード ${code} の相手が見つかりません`);
          members.push(invite.data().uid);
        }
        const unique = [...new Set(members)];
        if (unique.length < 2 || unique.length > 100)
          throw new Error("参加者は2〜100人です");
        const reference = await addDoc(collection(db, "conversations"), {
          type: "group",
          title: groupTitle.trim().slice(0, 80),
          memberIds: unique,
          acceptedBy: [user.uid],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          lastMessageAt: serverTimestamp(),
          lastMessage: null,
        });
        openChat({
          id: reference.id,
          type: "group",
          title: groupTitle.trim(),
          members: unique,
          accepted: [user.uid],
          lastAt: Date.now(),
          preview: "",
        });
        setInviteInput("");
        setGroupTitle("");
        return;
      }
      if (code.length !== 8)
        throw new Error("8文字の招待コードを入力してください");
      const invite = await getDoc(doc(db, "inviteCodes", code));
      const other = invite.data()?.uid as string | undefined;
      if (!other || other === user.uid) throw new Error("相手が見つかりません");
      const existing = chats.find(
        (chat) =>
          chat.type === "direct" &&
          chat.members.length === 2 &&
          chat.members.includes(other),
      );
      if (existing) {
        openChat(existing);
        return;
      }
      const reference = await addDoc(collection(db, "conversations"), {
        type: "direct",
        title: null,
        memberIds: [user.uid, other],
        acceptedBy: [user.uid],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastMessageAt: serverTimestamp(),
        lastMessage: null,
      });
      const next = {
        id: reference.id,
        type: "direct",
        title: "",
        members: [user.uid, other],
        accepted: [user.uid],
        lastAt: Date.now(),
        preview: "",
      };
      openChat(next);
      setInviteInput("");
    } catch (e) {
      setError(displayError(e));
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!user || !current || !cryptoEngine || !draft.trim()) return;
    const text = draft.trim().slice(0, 4000);
    setDraft("");
    setReply(null);
    setError("");
    const textarea = composerInput.current;
    if (textarea) textarea.style.height = "auto";
    try {
      await sendEnvelope({ t: "text", b: text });
    } catch (e) {
      setError(`送信できませんでした: ${displayError(e)}`);
    }
  }

  async function sendEnvelope(content: Envelope) {
    if (
      !user ||
      !current ||
      !cryptoEngine ||
      !current.accepted.includes(user.uid)
    )
      throw new Error("会話を承諾してください");
    const name =
      reply?.senderId === user.uid
        ? profile?.displayName || ""
        : peerNames[reply?.senderId || ""] || "";
    const payload = reply
      ? { ...content, r: { id: reply.id, name, excerpt: replyPreview(reply) } }
      : content;
    followMessages.current = true;
    await queueMessage(current, payload, {
      ...(reply ? { replyToId: reply.id, replyToName: name } : {}),
    });
  }

  const engineRef = useRef<WebCrypto | null>(null);
  engineRef.current = cryptoEngine;
  // アカウントごとに1本。前の人の書きかけが、次の人の画面で動かないように。
  const sendQueue = useMemo(
    () =>
      new SendQueue({
        engine: () => engineRef.current,
        owner: () => activeOwner.current,
        changed: (row) => {
          if (activeOwner.current !== row.owner) return;
          setOutbox((previous) =>
            previous.some((item) => item.id === row.id)
              ? previous.map((item) => (item.id === row.id ? row : item))
              : [...previous, row],
          );
        },
        sealed: (row) =>
          decrypted.current.set(`${row.conversation}:${row.id}`, {
            ciphertext: row.ciphertext!,
            content: row.content,
          }),
      }),
    [user?.uid],
  );
  useEffect(() => () => sendQueue.close(), [sendQueue]);

  function queueMessage(
    chat: { id: string; members: string[] },
    content: Envelope,
    extra: Partial<OutgoingMessage> = {},
  ) {
    return sendQueue.send({
      id: doc(collection(db, "conversations", chat.id, "messages")).id,
      owner: user!.uid,
      conversation: chat.id,
      members: [...chat.members],
      content,
      sentAt: Date.now(),
      delivery: "sending",
      ...extra,
    });
  }

  // 閉じている間に止まった送信と通知の続き。開いたとき、画面に戻ったとき、回線が戻ったときに動かす。
  const settled = useRef(new Set<string>());
  useEffect(() => {
    if (!user || !cryptoEngine) return;
    const resume = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      for (const row of outbox) {
        if (row.owner !== user.uid || sendQueue.busy(row.id)) continue;
        if (row.acknowledgedAt) {
          if (row.notificationPending) void sendQueue.notify(row).catch(() => {});
        } else if (!settled.current.has(row.id)) {
          // 自動でやり直すのは1回だけ。あとは「再送」で。
          settled.current.add(row.id);
          if (resumable(row)) void sendQueue.send(row).catch(() => {});
          else {
            if (row.delivery === "sending")
              setOutbox((previous) =>
                previous.map((item) => (item.id === row.id ? { ...item, delivery: "failed" } : item)),
              );
            void sendQueue.settle(row).catch(() => {});
          }
        }
      }
    };
    resume();
    const timer = setInterval(resume, 30000);
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [user?.uid, cryptoEngine, outbox, sendQueue]);

  function retrySend(id: string) {
    const row = outbox.find((item) => item.id === id);
    if (row)
      void sendQueue.send(row).catch((error) =>
        setError(`送信できませんでした: ${displayError(error)}`),
      );
  }

  async function sendAttachment(
    file: File,
    edited?: Blob,
    includeOriginal = false,
  ) {
    if (
      !user ||
      !current ||
      !cryptoEngine ||
      busy ||
      !current.accepted.includes(user.uid)
    )
      return;
    const controller = new AbortController();
    mediaAbort.current = controller;
    const signal = controller.signal;
    setBusy(true);
    setError("");
    try {
      if (file.size > 500 * 1024 * 1024)
        throw new Error("500MB以内のファイルを選んでください");
      let content: Envelope;
      if (file.type.startsWith("image/")) {
        setMediaProgress({ label: "写真を圧縮しています", percent: 0 });
        const image = await imageBytes(edited || file),
          thumb = await imageBytes(edited || file, 32, 0.7, 6 * 1024, 0.2);
        signal.throwIfAborted();
        content = {
          t: "image",
          ...(await uploadMedia(
            image.bytes,
            "perm",
            (percent) =>
              setMediaProgress({ label: "写真を送信しています", percent }),
            signal,
            current!.id,
          )),
          w: image.w,
          h: image.h,
          th: base64(thumb.bytes),
        };
        if (includeOriginal) {
          if (file.size > 100 * 1024 * 1024)
            throw new Error("元の写真は100MB以内にしてください");
          const original = await uploadMedia(
            new Uint8Array(await file.arrayBuffer()),
            "orig",
            (percent) =>
              setMediaProgress({ label: "元の写真を送信しています", percent }),
            signal,
            current!.id,
          );
          Object.assign(content, {
            oid: original.id,
            ok: original.k,
            on: original.n,
            om: file.type,
          });
        }
      } else if (
        file.type.startsWith("video/") ||
        /\.(mp4|mov|m4v|webm)$/i.test(file.name)
      ) {
        const { prepareVideo } = await import("./video");
        const video = await prepareVideo(
          file,
          (percent) =>
            setMediaProgress({ label: "動画を720pに変換しています", percent }),
          signal,
        );
        content = {
          t: "video",
          w: video.w,
          h: video.h,
          ms: video.ms,
          th: video.th,
          ...(await uploadMedia(
            video.bytes,
            "perm",
            (percent) =>
              setMediaProgress({ label: "動画を送信しています", percent }),
            signal,
            current!.id,
          )),
        };
      } else throw new Error("写真または動画を選んでください");
      signal.throwIfAborted();
      // ファイルは送り終えた。本文が届くまで入力欄をふさがない。
      void sendEnvelope(content).catch((e) =>
        setError(`送信できませんでした: ${displayError(e)}`),
      );
      setReply(null);
      setPhotoFile(null);
    } catch (e) {
      if (!signal.aborted) {
        setError(displayError(e));
        if (edited) throw e;
      }
    } finally {
      if (mediaAbort.current === controller) mediaAbort.current = null;
      setMediaProgress(null);
      setBusy(false);
    }
  }

  async function sendSticker(id: string) {
    if (
      !user ||
      !current ||
      !cryptoEngine ||
      !current.accepted.includes(user.uid)
    )
      throw new Error("会話を承諾してください");
    await sendEnvelope({ t: "sticker", s: id });
    setReply(null);
  }

  async function reactTo(message: Message, index: number) {
    if (!current || !user) return;
    try {
      await updateDoc(
        doc(db, "conversations", current.id, "messages", message.id),
        {
          [`reactions.${user.uid}`]:
            message.reactions?.[user.uid] === index ? deleteField() : index,
        },
      );
      setReactionTarget(null);
    } catch (e) {
      setError(displayError(e));
    }
  }

  async function accept(chat: Chat) {
    if (!user) return;
    try {
      await updateDoc(doc(db, "conversations", chat.id), {
        acceptedBy: arrayUnion(user.uid),
        updatedAt: serverTimestamp(),
      });
    } catch (e) {
      setError(displayError(e));
    }
  }

  async function retract(message: Message) {
    if (
      !current ||
      !user ||
      message.senderId !== user.uid ||
      !window.confirm("このメッセージを取り消しますか？")
    )
      return;
    const conversation = current;
    try {
      await retractMessage(
        db,
        conversation.id,
        message.id,
        user.uid,
        conversation.members,
      );
      await deleteMedia(message.content);
    } catch (e) {
      setError(displayError(e));
    }
  }

  useEffect(() => {
    const retired = () => {
      setStoragePaused(true);
      mediaAbort.current?.abort();
      decrypted.current.clear();
      drafts.current.clear();
      setDraft("");
      setOutbox([]);
      setMessageView(null);
      setChats([]);
      void cryptoEngine?.close();
    };
    window.addEventListener("rinowa-account-retired", retired);
    return () => window.removeEventListener("rinowa-account-retired", retired);
  }, [cryptoEngine]);
  if (storagePaused)
    return (
      <div className="loading" role="status">
        <p>
          端末の保存データを削除しています。他のRinowaのタブは閉じてください。
        </p>
        <button onClick={() => location.reload()}>Rinowaを開き直す</button>
      </div>
    );
  if (emailAction) return <EmailAction onDone={() => setEmailAction(false)} />;
  if (suspended)
    return <SuspendedScreen onSignOut={() => void signOut(auth)} />;
  if (authUser === undefined || session.checking) return <StartupSplash />;
  if (session.problem)
    return (
      <div className="loading">
        <p role="alert">{session.problem}</p>
        <button onClick={() => void session.refresh()}>もう一度確認する</button>
      </div>
    );
  if (authUser && !user) return <VerifyEmail user={authUser} />;
  if (!user)
    return <AuthScreen onError={setError} error={error} config={config} />;
  if (gateEngine)
    return (
      <DeviceVerificationPage
        engine={gateEngine}
        onTrusted={() => admitRef.current?.(gateEngine)}
        onSignOut={() => {
          setError("");
          void signOut(auth);
        }}
      />
    );
  if (!cryptoEngine || recoveryReady === null)
    return <StartupSplash error={error} />;
  let setupProgress = "";
  try {
    setupProgress = localStorage.getItem(`rinowa-setup-step:${user.uid}`) || "";
  } catch {
    /* 進み具合の保存は、できなくてもよい。 */
  }
  const setupFinished =
    finishedSetupOwner === user.uid ||
    setupProgress === "done";
  if (!setupFinished)
    return (
      <GettingStarted
        key={user.uid}
        uid={user.uid}
        backupReady={recoveryReady}
        onCompleted={completeSetup}
        onSignOut={() => {
          setError("");
          void signOut(auth);
        }}
        backup={(onSkip) => (
          <BackupSetup user={user} engine={cryptoEngine} onSkip={onSkip} />
        )}
      />
    );
  if (chatOwnerReady !== user.uid) return <StartupSplash error={error} />;
  return (
    <div className="app-shell">
      <aside className={`sidebar ${current ? "mobile-hide" : ""}`}>
        <header className="sidebar-head">
          <div className="brand">
            <BrandMark />
            <span className="brand-title">Rinowa</span>
          </div>
          <div className="home-actions">
            <button
              className="icon-button"
              aria-label="検索"
              aria-expanded={searchOpen}
              onClick={() => setSearchOpen(!searchOpen)}
            >
              <Search size={21} />
            </button>
            <button
              className="icon-button"
              aria-label="アカウント"
              onClick={() => {
                navigate({ ...screen, page: "account", account: "account" });
              }}
            >
              <Settings className="desktop-icon" size={21} />
              <UserRound className="mobile-icon" size={23} />
            </button>
          </div>
        </header>
        {searchOpen && (
          <SearchPanel
            uid={user.uid}
            engine={cryptoEngine}
            chats={chats}
            chatName={chatName}
            senderName={(id) =>
              id === user.uid
                ? profile?.displayName || "自分"
                : peerNames[id] || "退会したユーザー"
            }
            onOpenChat={openChat}
            onOpenMessage={(chat, mark) => {
              openChat(chat);
              setSearchMark(mark);
            }}
            onClose={() => setSearchOpen(false)}
          />
        )}
        <div className="section-line" hidden={searchOpen}>
          <strong>メッセージ</strong>
          <button
            className="add-button"
            onClick={() => {
              navigate({
                page: "invite",
                conversation: null,
                account: "account",
              });
            }}
            aria-label="新しい会話"
          >
            <Plus size={24} />
          </button>
        </div>
        <div className="chat-list" hidden={searchOpen}>
          {chats.map((chat) => (
            <button
              className={`chat-item ${current?.id === chat.id ? "selected" : ""}`}
              key={chat.id}
              onClick={() => {
                openChat(chat);
              }}
            >
              <Avatar
                uid={chat.members.find((id) => id !== user.uid)}
                name={chatName(chat)}
                group={chat.type === "group"}
              />
              <span className="chat-copy">
                <span className="chat-heading">
                  <span className="chat-title">
                    {chatName(chat) || (
                      <i className="name-loading" role="status" aria-label="読み込み中" />
                    )}
                  </span>
                  <span className="chat-time">
                    {formatListTime(chat.lastAt)}
                  </span>
                </span>
                <span className="chat-preview">
                  {chat.accepted.includes(user.uid) &&
                    (chatPreviews[chat.id]?.senderId || chat.lastSenderId) ===
                      user.uid &&
                    (chatPreviews[chat.id]?.text ||
                      (!chat.preview.includes("🔒") && chat.preview)) &&
                    "自分: "}
                  {chat.accepted.includes(user.uid)
                    ? (chat.preview.includes("🔒")
                        ? chatPreviews[chat.id]?.text ||
                          (chat.lastAt < hiddenBefore
                            ? "表示できるメッセージはありません"
                            : <SyncingPreview key={chat.lastAt} />)
                        : chat.preview) || "会話をはじめましょう"
                    : "招待が届いています"}
                </span>
              </span>
            </button>
          ))}
          {(chatPages.more || chatPages.error) && (
            <button
              className="row-button"
              disabled={chatPages.loading}
              onClick={() =>
                chatPages.error
                  ? chatPager.current?.retry()
                  : chatPager.current?.more()
              }
            >
              {chatPages.loading
                ? "読み込み中…"
                : chatPages.error
                  ? "もう一度読み込む"
                  : "以前の会話を表示"}
            </button>
          )}
          {chats.length === 0 && !chatPages.loading && (
            <div className="empty-list">
              <MessageCircle size={29} />
              <h3>まだ会話がありません</h3>
              <p>招待コードを交換すると、相手と話しはじめられます。</p>
              <button className="primary" onClick={() => openPage("invite")}>
                会話をはじめる
              </button>
            </div>
          )}
        </div>
        <button
          className="new-chat-mobile"
          aria-label="新しい会話"
          onClick={() =>
            navigate({ page: "invite", conversation: null, account: "account" })
          }
        >
          <Plus size={27} />
        </button>
      </aside>
      <main className={`main-panel ${current ? "mobile-show" : ""}`}>
        {cryptoEngine && (
          <Calls
            uid={user.uid}
            chats={chats}
            current={page === "chats" ? current : null}
            engine={cryptoEngine}
            onError={setError}
            onRecord={(chat, content) => void queueMessage(chat, content, { silent: true }).catch(() => {})}
          />
        )}
        {error && (
          <div className="error" role="alert">
            {error}
            <button onClick={() => setError("")} aria-label="閉じる">
              <X size={16} />
            </button>
          </div>
        )}
        {page === "account" ? (
          <Account
            page={accountPage}
            onPage={(account) =>
              navigate({ ...screen, page: "account", account })
            }
            onHistoryRestored={
              accountPage === "backup"
                ? () => {
                    navigate({
                      page: "chats",
                      conversation: screen.conversation,
                      account: "account",
                    });
                  }
                : undefined
            }
            user={user}
            profile={profile}
            chats={chats}
            engine={cryptoEngine}
            onProfile={setProfile}
            onBack={goBack}
            onError={setError}
          />
        ) : page === "safety" ? (
          <Safety
            engine={cryptoEngine}
            peer={current?.members.find((id) => id !== user.uid)}
            onBack={goBack}
            onError={setError}
          />
        ) : page === "invite" ? (
          <section className="detail-page">
            <button className="back" onClick={goBack}>
              <ArrowLeft size={19} /> 戻る
            </button>
            <div className="page-icon">
              <Users size={27} />
            </div>
            <h1>会話をはじめる</h1>
            <p>相手から聞いた招待コードを入力してください。</p>
            <button
              className="row-button"
              onClick={() => {
                setGroupMode(!groupMode);
                setInviteInput("");
              }}
            >
              {groupMode ? "1対1の会話に切り替える" : "グループを作る"}
            </button>
            {groupMode && (
              <label className="field-label">
                グループ名
                <input
                  className="field"
                  value={groupTitle}
                  maxLength={80}
                  onChange={(e) => setGroupTitle(e.target.value)}
                />
              </label>
            )}
            <label className="field-label">
              {groupMode
                ? "参加者の招待コード（スペースで区切る）"
                : "招待コード"}
            </label>
            <input
              className="field invite-field"
              maxLength={groupMode ? 999 : 9}
              placeholder="ABCD-EFGH"
              value={inviteInput}
              onChange={(e) => setInviteInput(e.target.value)}
            />
            <button
              className="primary wide"
              onClick={createConversation}
              disabled={busy}
            >
              {groupMode ? "グループを作成" : "相手を探す"}
            </button>
          </section>
        ) : current ? (
          <>
            <header className="conversation-head">
              <button
                className="icon-button back-mobile"
                onClick={backFromChat}
                aria-label="戻る"
              >
                <ArrowLeft size={22} />
              </button>
              <Avatar
                uid={current.members.find((id) => id !== user.uid)}
                name={chatName(current)}
                group={current.type === "group"}
                onOpen={
                  current.type === "group"
                    ? undefined
                    : () => {
                        const uid = current.members.find(
                          (id) => id !== user.uid,
                        );
                        if (uid)
                          setPeerProfile({ uid, name: chatName(current) });
                      }
                }
              />
              <div>
                <strong>
                  {chatName(current) || (
                    <i className="name-loading" role="status" aria-label="読み込み中" />
                  )}
                </strong>
                <small>
                  {current.type === "group"
                    ? `${current.members.length}人のグループ`
                    : "暗号化された会話"}
                </small>
              </div>
              <button
                className="icon-button more"
                aria-label="その他"
                onClick={() => openPage("safety")}
              >
                <MoreHorizontal size={22} />
              </button>
            </header>
            {!current.accepted.includes(user.uid) && (
              <div className="invitation-banner">
                この会話への招待が届いています{" "}
                <button onClick={() => accept(current)}>承諾</button>
              </div>
            )}
            {visibleMessages.length > 0 && (
              <ThreadSync
                key={current.id}
                rows={waitingMessages}
                alone={false}
                onHide={hideUnreadable}
              />
            )}
            <div className="message-pane">
              <div className="messages" ref={attachList}>
                {threadMessages.length >= messageLimit && (
                  <button
                    className="text-button"
                    onClick={() => {
                      if (hiddenBefore) setSeekingFrom(visibleMessages.length);
                      setMessageLimit(messageLimit + RECENT_THREAD_MESSAGES);
                    }}
                  >
                    以前のメッセージを表示
                  </button>
                )}
                {visibleMessages.length === 0 && waitingMessages.length > 0 && (
                  <ThreadSync
                    key={current.id}
                    rows={waitingMessages}
                    alone
                    onHide={hideUnreadable}
                  />
                )}
                {visibleMessages.length === 0 &&
                  waitingMessages.length === 0 &&
                  undecrypted.length > 0 && (
                    <div className="conversation-empty" role="status">
                      表示できるメッセージはありません
                    </div>
                  )}
                {threadMessages.length === 0 && (
                  <div className="conversation-empty" role="status">
                    {messageView?.conversation === current.id
                      ? "会話のはじまりです"
                      : "メッセージを読み込んでいます…"}
                  </div>
                )}
                {visibleMessages.map((message, index) => (
                  <React.Fragment key={message.id}>
                    {(index === 0 ||
                      dayKey(visibleMessages[index - 1].sentAt) !==
                        dayKey(message.sentAt)) && (
                      <div className="day-marker">
                        {formatDay(message.sentAt)}
                      </div>
                    )}{" "}
                    {message.id === firstUnreadId && (
                      <div
                        className="unread-divider"
                        role="separator"
                        aria-label="ここから未読"
                      >
                        ここから未読
                      </div>
                    )}
                    <MarkedQuery.Provider
                      value={searchMark?.id === message.id ? searchMark.query : ""}
                    >
                    <ErrorBoundary
                      fallback={<div className="retracted-notice">このメッセージは表示できません</div>}
                    >
                    <ChatMessage
                      message={message}
                      outgoing={message.senderId === user.uid}
                      time={
                        message.localWrite ? "" : formatTime(message.sentAt)
                      }
                      read={
                        !message.delivery &&
                        !message.localWrite &&
                        message.senderId === user.uid &&
                        Object.entries(reads).some(
                          ([id, time]) =>
                            id !== user.uid && time >= message.sentAt,
                        )
                      }
                      senderName={
                        peerNames[message.senderId] ||
                        (current.type === "group" ? "相手" : chatName(current))
                      }
                      groupChat={current.type === "group"}
                      grouped={
                        message.id !== firstUnreadId &&
                        sameGroup(visibleMessages[index - 1], message)
                      }
                      showMeta={
                        message.content?.t === "call" ||
                        visibleMessages[index + 1]?.content?.t === "call" ||
                        visibleMessages[index + 1]?.id === firstUnreadId ||
                        !sameGroup(message, visibleMessages[index + 1])
                      }
                      onOpenProfile={() =>
                        setPeerProfile({
                          uid: message.senderId,
                          name:
                            peerNames[message.senderId] || chatName(current),
                        })
                      }
                      replyExcerpt={replyPreview(
                        visibleMessages.find(
                          (item) =>
                            item.id ===
                            (message.content?.r?.id || message.replyToId),
                        ),
                        message.content?.r?.excerpt,
                      )}
                      reactionOpen={reactionTarget === message.id}
                      onReply={() => setReply(message)}
                      onRetract={() => void retract(message)}
                      onToggleReaction={() =>
                        setReactionTarget(
                          reactionTarget === message.id ? null : message.id,
                        )
                      }
                      onReact={(i) => void reactTo(message, i)}
                      onRetry={() => retrySend(message.id)}
                      animateArrival={message.sentAt >= animationStart.current}
                    />
                    </ErrorBoundary>
                    </MarkedQuery.Provider>
                  </React.Fragment>
                ))}
              </div>
              {showLatest && (
                <button
                  className="jump-latest"
                  aria-label="最新のメッセージへ"
                  onClick={jumpToLatest}
                >
                  <ArrowDown size={23} />
                </button>
              )}
            </div>
            {showStickers && (
              <Stickers
                uid={user.uid}
                disabled={
                  busy || !cryptoEngine || !current.accepted.includes(user.uid)
                }
                onSend={sendSticker}
                onClose={() => setShowStickers(false)}
                onError={setError}
              />
            )}
            {reply && (
              <div className="reply-banner">
                返信: {replyPreview(reply)}
                <button onClick={() => setReply(null)}>×</button>
              </div>
            )}
            {photoFile && (
              <PhotoEditor
                file={photoFile}
                busy={busy}
                progress={mediaProgress}
                onCancel={() => mediaAbort.current?.abort()}
                allowOriginal
                onClose={() => setPhotoFile(null)}
                onConfirm={(edited, original) =>
                  sendAttachment(photoFile, edited, original)
                }
              />
            )}
            {mediaProgress && (
              <div className="media-progress" role="status">
                <span>
                  {mediaProgress.label} {mediaProgress.percent}%
                </span>
                <progress max="100" value={mediaProgress.percent} />
                <button
                  type="button"
                  onClick={() => mediaAbort.current?.abort()}
                >
                  キャンセル
                </button>
              </div>
            )}
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <label
                className="attachment-button"
                aria-label="写真・動画を送信"
              >
                ＋
                <input
                  type="file"
                  accept="image/*,video/*,.mov,.m4v"
                  disabled={
                    busy ||
                    !cryptoEngine ||
                    !current.accepted.includes(user.uid)
                  }
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) {
                      if (file.type.startsWith("image/")) setPhotoFile(file);
                      else void sendAttachment(file);
                    }
                  }}
                />
              </label>
              <button
                type="button"
                aria-label="スタンプ"
                onClick={() => setShowStickers(!showStickers)}
              >
                <Sticker size={21} />
              </button>
              <textarea
                ref={composerInput}
                rows={1}
                maxLength={4000}
                aria-label="メッセージ"
                placeholder={
                  cryptoEngine ? "メッセージ" : "暗号鍵を準備しています"
                }
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  e.target.style.height = "auto";
                  e.target.style.height = `${Math.min(140, e.target.scrollHeight)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void send();
                  }
                }}
                disabled={!cryptoEngine || !current.accepted.includes(user.uid)}
              />
              <SendButton
                disabled={
                  !cryptoEngine ||
                  !current.accepted.includes(user.uid) ||
                  !draft.trim()
                }
              />
            </form>
          </>
        ) : (
          <div className="welcome">
            <BrandMark className="welcome-mark" />
            <h1>Rinowa</h1>
            <p>会話を選んで、メッセージをはじめましょう。</p>
            <span>
              <LockKeyhole size={16} /> プライベートな会話
            </span>
          </div>
        )}
      </main>
      {peerProfile && (
        <PeerProfile
          key={peerProfile.uid}
          uid={peerProfile.uid}
          name={peerProfile.name}
          onClose={() => setPeerProfile(null)}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  new URLSearchParams(location.search).get("settings") === "version" ? (
    <VersionSettings
      onBack={() => {
        location.href = import.meta.env.BASE_URL;
      }}
    />
  ) : (
    <ErrorBoundary fallback={<BrokenScreen />}>
      <App />
    </ErrorBoundary>
  ),
);
