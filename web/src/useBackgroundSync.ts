import type { User } from "firebase/auth";
import { useEffect, useRef } from "react";
import type { Chat } from "./appModel";
import { automaticBackup } from "./automaticBackup";
import type { WebCrypto } from "./crypto";
import { renewDriveSession } from "./drive";
import { enableNotifications } from "./notifications";
import { pushSettings } from "./pushStorage";

/**
 * ログイン中の裏の定期処理。1分ごとの自動バックアップと、通知を開くための鍵の用意、
 * 許可済みの通知の登録し直し。
 */
export function useBackgroundSync(user: User | null | undefined, cryptoEngine: WebCrypto | null, chats: Chat[]) {
  const backupChats = useRef<Chat[]>([]);
  backupChats.current = chats;
  useEffect(() => {
    if (!user || !cryptoEngine) return;
    const uid = user.uid;
    let alive = true;
    const tick = () => {
      if (!alive) return;
      void renewDriveSession(user)
        .then((session) => {
          if (alive && session)
            return automaticBackup(
              uid,
              backupChats.current,
              cryptoEngine,
              session.token,
            );
        })
        .catch(() => {});
    };
    const cacheKeys = () => {
      if (alive) void cryptoEngine.cacheNotificationKeys().catch(() => {});
    };
    cacheKeys();
    window.addEventListener("rinowa-push-settings", cacheKeys);
    tick();
    const timer = setInterval(tick, 60000);
    window.addEventListener("rinowa-drive-connected", tick);
    if (
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    )
      void pushSettings(uid)
        .then((value) => {
          if (alive && value?.enabled !== false)
            return enableNotifications(uid);
        })
        .catch(() => {});
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("rinowa-push-settings", cacheKeys);
      window.removeEventListener("rinowa-drive-connected", tick);
    };
  }, [user?.uid, cryptoEngine]);
}
