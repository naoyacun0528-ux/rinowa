import { appCheckHeaders } from "./attestation";
import { auth } from "./firebase";
import { iceLease } from "./iceLease";

export async function loadIceLease() {
  const began = Date.now();
  const user = auth.currentUser;
  if (!user) throw Error("ログインし直してください");
  const response = await fetch("/api/ice.php", {
    method: "POST",
    headers: {
      ...(await appCheckHeaders()),
      Authorization: `Bearer ${await user.getIdToken()}`,
      "Content-Type": "application/json",
    },
    body: "{}",
    signal: AbortSignal.timeout(16000),
  });
  if (!response.ok || auth.currentUser?.uid !== user.uid)
    throw Error("中継サーバーを取得できません");
  return iceLease(await response.json(), began);
}
