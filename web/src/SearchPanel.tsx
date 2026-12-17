import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Avatar } from "./Avatar";
import type { Chat } from "./appModel";
import type { WebCrypto } from "./crypto";
import { refreshRows, storedRows, type SearchRow } from "./searchIndex";
import { ranges, snippet } from "./searchText";
import { Marked, type SearchMark } from "./SearchMark";

const tabs = ["すべて", "トーク", "メッセージ", "友だち"] as const;
type Tab = (typeof tabs)[number];

function date(at: number) {
  const then = new Date(at),
    now = new Date();
  if (then.toDateString() === now.toDateString())
    return `${then.getHours()}:${String(then.getMinutes()).padStart(2, "0")}`;
  const day = `${then.getMonth() + 1}/${then.getDate()}`;
  return then.getFullYear() === now.getFullYear() ? day : `${then.getFullYear()}/${day}`;
}

export function SearchPanel({
  uid,
  engine,
  chats,
  chatName,
  senderName,
  onOpenChat,
  onOpenMessage,
  onClose,
}: {
  uid: string;
  engine: WebCrypto | null;
  chats: Chat[];
  chatName: (chat: Chat) => string;
  senderName: (uid: string) => string;
  onOpenChat: (chat: Chat) => void;
  onOpenMessage: (chat: Chat, mark: SearchMark) => void;
  onClose: () => void;
}) {
  const [input, setInput] = useState(""),
    [word, setWord] = useState(""),
    [tab, setTab] = useState<Tab>("すべて"),
    [expanded, setExpanded] = useState<string | null>(null),
    [rows, setRows] = useState<Record<string, SearchRow[]>>({}),
    [updating, setUpdating] = useState(true);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  useEffect(() => {
    const timer = setTimeout(() => setWord(input.trim()), 120);
    return () => clearTimeout(timer);
  }, [input]);

  const ids = chats.map((chat) => chat.id).join("|");
  useEffect(() => {
    let alive = true;
    void (async () => {
      setUpdating(true);
      // 先に端末の控えで引けるようにして、新着はそのあと足す。
      for (const id of ids ? ids.split("|") : []) {
        const stored = await storedRows(uid, id);
        if (!alive) return;
        setRows((previous) => ({ ...previous, [id]: stored }));
      }
      if (engine)
        for (const id of ids ? ids.split("|") : []) {
          const fresh = await refreshRows(uid, id, engine);
          if (!alive) return;
          setRows((previous) => ({ ...previous, [id]: fresh }));
        }
      if (alive) setUpdating(false);
    })();
    return () => {
      alive = false;
    };
  }, [uid, engine, ids]);

  const talks = useMemo(
    () => (word ? chats.filter((chat) => ranges(chatName(chat), word).length) : []),
    [chats, word, chatName],
  );
  const friends = talks.filter((chat) => chat.type !== "group" && chat.members.some((id) => id !== uid));
  const groups = useMemo(
    () =>
      word
        ? chats
            .map((chat) => ({
              chat,
              hits: (rows[chat.id] || [])
                .filter((row) => ranges(row.text, word).length)
                .sort((a, b) => b.sentAt - a.sentAt),
            }))
            .filter((group) => group.hits.length)
            .sort((a, b) => b.hits[0].sentAt - a.hits[0].sentAt)
        : [],
    [chats, rows, word],
  );
  const open = groups.find((group) => group.chat.id === expanded);
  const peer = (chat: Chat) => chat.members.find((id) => id !== uid);
  const talkRow = (chat: Chat) => (
    <button className="search-result" key={chat.id} onClick={() => onOpenChat(chat)}>
      <Avatar uid={peer(chat)} name={chatName(chat)} group={chat.type === "group"} />
      <span className="search-copy">
        <strong><Marked text={chatName(chat)} query={word} /></strong>
      </span>
    </button>
  );
  const show = (name: Tab) => tab === "すべて" || tab === name;
  const heading = (name: Tab) => tab === "すべて" && <h3>{name}</h3>;
  const count =
    (show("トーク") ? talks.length : 0) + (show("メッセージ") ? groups.length : 0) + (show("友だち") ? friends.length : 0);

  return (
    <div className="search-panel">
      <div className="search-bar">
        <button className="icon-button" aria-label="検索を閉じる" onClick={() => (open ? setExpanded(null) : onClose())}>
          <ArrowLeft size={20} />
        </button>
        <input
          ref={field}
          placeholder="検索"
          aria-label="検索する語"
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
            setExpanded(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") open ? setExpanded(null) : onClose();
          }}
        />
      </div>
      {!open && (
        <div className="search-tabs" role="tablist">
          {tabs.map((name) => (
            <button key={name} role="tab" aria-selected={name === tab} onClick={() => setTab(name)}>
              {name}
            </button>
          ))}
        </div>
      )}
      <div className="search-results">
        {!word ? (
          <p className="search-note">トーク名、メッセージ、友だちの名前で探せます</p>
        ) : open ? (
          <>
            <h3>{chatName(open.chat)}・{open.hits.length}件</h3>
            {open.hits.map((hit) => (
              <button
                className="search-result hit"
                key={hit.id}
                onClick={() => onOpenMessage(open.chat, { conversation: open.chat.id, id: hit.id, query: word })}
              >
                <Avatar uid={hit.sender} name={senderName(hit.sender)} />
                <span className="search-copy">
                  <span className="search-head">
                    <strong>{senderName(hit.sender)}</strong>
                    <time>{date(hit.sentAt)}</time>
                  </span>
                  <span className="search-text"><Marked text={hit.text} query={word} /></span>
                </span>
              </button>
            ))}
          </>
        ) : (
          <>
            {show("トーク") && talks.length > 0 && (
              <>
                {heading("トーク")}
                {talks.map(talkRow)}
              </>
            )}
            {show("メッセージ") && groups.length > 0 && (
              <>
                {heading("メッセージ")}
                {groups.map(({ chat, hits }) => (
                  <button className="search-result" key={chat.id} onClick={() => setExpanded(chat.id)}>
                    <Avatar uid={peer(chat)} name={chatName(chat)} group={chat.type === "group"} />
                    <span className="search-copy">
                      <span className="search-head">
                        <strong>{chatName(chat)}</strong>
                        <time>{date(hits[0].sentAt)}</time>
                      </span>
                      <span className="search-text one">
                        {hits.length > 1 ? `${hits.length}件のメッセージ` : <Marked text={snippet(hits[0].text, word)} query={word} />}
                      </span>
                    </span>
                  </button>
                ))}
              </>
            )}
            {show("友だち") && friends.length > 0 && (
              <>
                {heading("友だち")}
                {friends.map(talkRow)}
              </>
            )}
            {count === 0 && <p className="search-note">{updating ? "探しています…" : "見つかりませんでした"}</p>}
          </>
        )}
      </div>
    </div>
  );
}
