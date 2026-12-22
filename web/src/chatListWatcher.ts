import type { User } from "firebase/auth";
import { collection, getDoc, getDocFromCache, query, where } from "firebase/firestore";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { displayError, people, userIds, type Chat } from "./appModel";
import { observeCursorPages, type PageState } from "./cursorPages";
import { db } from "./firebase";

type Setter<T> = Dispatch<SetStateAction<T>>;

/**
 * 自分が参加している会話の一覧と、相手の表示名を見張る。
 *
 * 名前はまず手元の控えから出し、相手ごとに別々にサーバーから取り直す（遅い相手がいても一覧は止まらない）。
 * 戻り値で見張りを止める。
 */
export function watchChatList({
  user,
  chatPager,
  setPeerNames,
  setChats,
  setChatOwnerReady,
  setChatPages,
  setError,
}: {
  user: User;
  chatPager: MutableRefObject<ReturnType<typeof observeCursorPages> | null>;
  setPeerNames: Setter<Record<string, string>>;
  setChats: Setter<Chat[]>;
  setChatOwnerReady: Setter<string | null>;
  setChatPages: Setter<PageState>;
  setError: Setter<string>;
}): () => void {
  let alive = true,
    generation = 0;
  // 一覧は1通届くたびに流れてくる。そのたびに全員の名前を取り直さない。
  const namedAt = new Map<string, number>();
  setPeerNames({});
  setChats([]);
  setChatOwnerReady(null);
  const pager = observeCursorPages(
    query(
      collection(db, "conversations"),
      where("memberIds", "array-contains", user.uid),
    ),
    "lastMessageAt",
    async (documents) => {
      if (!alive) return;
      const rows = documents.map((snapshot) => {
        const d = snapshot.data({ serverTimestamps: "estimate" });
        return {
          id: snapshot.id,
          type: d.type === "group" ? "group" : "direct",
          title: typeof d.title === "string" ? d.title : "",
          members: userIds(d.memberIds),
          accepted: userIds(d.acceptedBy || d.memberIds),
          lastAt: d.lastMessageAt?.toMillis?.() || 0,
          preview: typeof d.lastMessage?.preview === "string" ? d.lastMessage.preview : "",
          lastSenderId: d.lastMessage?.senderId,
        } as Chat;
      });
      const token = ++generation;
      const ids = [...new Set(rows.flatMap((chat) => chat.members))].filter(
        (id) => id !== user.uid,
      );
      const names = await Promise.all(
        ids.map(async (id) => {
          const cached = await getDocFromCache(people(id)).catch(() => null);
          return [id, cached?.data()?.displayName] as const;
        }),
      );
      if (!alive || token !== generation) return;
      setPeerNames((previous) => ({
        ...previous,
        ...Object.fromEntries(names.filter(([, name]) => !!name)),
      }));
      setChats(rows);
      setChatOwnerReady(user.uid);
      // 相手ごとに別々に更新する。遅い相手がいても一覧は止まらない。
      for (const id of ids) {
        if (Date.now() - (namedAt.get(id) || 0) < 60000) continue;
        namedAt.set(id, Date.now());
        void getDoc(people(id))
          .then((item) => {
            // 手元に無いだけなのか、本当に退会したのかは、サーバーに聞けたときしか分からない。
            if (!item.exists() && item.metadata.fromCache) return namedAt.delete(id);
            if (alive)
              setPeerNames((previous) => ({
                ...previous,
                [id]: item.data()?.displayName || "退会したユーザー",
              }));
          })
          .catch(() => namedAt.delete(id));
      }
    },
    (value) => {
      if (alive) setChatPages(value);
    },
    (e, attempt) => {
      if (alive) {
        // 1回目は黙ってつなぎ直す。続くときだけ知らせる。
        if (attempt > 1) setError(`会話一覧: ${displayError(e)}`);
        setChatOwnerReady(user.uid);
      }
    },
  );
  chatPager.current = pager;
  return () => {
    alive = false;
    pager.close();
    chatPager.current = null;
  };
}
