import type { User } from "firebase/auth";
import { collection, getDoc, getDocFromCache, query, where } from "firebase/firestore";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { displayError, people, type Chat } from "./appModel";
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
          type: d.type || "direct",
          title: d.title || "",
          members: d.memberIds || [],
          accepted: d.acceptedBy || d.memberIds || [],
          lastAt: d.lastMessageAt?.toMillis?.() || 0,
          preview: d.lastMessage?.preview || "",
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
      for (const id of ids)
        void getDoc(people(id))
          .then((item) => {
            if (alive && token === generation)
              setPeerNames((previous) => ({
                ...previous,
                [id]: item.data()?.displayName || "退会したユーザー",
              }));
          })
          .catch(() => {});
    },
    (value) => {
      if (alive) setChatPages(value);
    },
    (e) => {
      if (alive) {
        setError(`会話一覧: ${displayError(e)}`);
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
