import type { User } from "firebase/auth";
import { appCheckHeaders } from "./attestation";
import { db } from "./firebase";
import { deviceLabel } from "./deviceLabel";

/** 確認済みの端末。公開鍵は含まない。 */
export type TrustedDevice = {
  device: string;
  label: string;
  platform: string;
  verifiedAt: string;
  current: boolean;
};

export type StatusResult = {
  verified: boolean;
  secret?: string;
};

export type VerifyResult =
  | { verified: true; secret?: string }
  | { verified: false; reason: "wrong" | "expired" | "locked" | "none" };

/** サーバーが断ったとき。retryAfter は待つ秒数。 */
export class DeviceVerificationError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter = 0,
  ) {
    super(`device-verification:${status}`);
  }
}

async function call<T>(user: User, body: Record<string, string>, proof?: string): Promise<T> {
  // 通信が悪くても、起動をいつまでも止めない。
  const response = await fetch("/api/device-verify.php", {
    method: "POST",
    signal: AbortSignal.timeout(12000),
    headers: {
      ...(await appCheckHeaders()),
      "Content-Type": "application/json",
      "X-Requested-With": "XmlHttpRequest",
      Authorization: `Bearer ${proof ?? (await user.getIdToken())}`,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new DeviceVerificationError(
      response.status,
      Number(response.headers.get("Retry-After")) || 0,
    );
  return response.json();
}

// --- エミュレータ ----------------------------------------------------------
// ローカルにはサーバーが無い。試験でも本番と同じ Rules を通せるよう、サーバーと同じ判定を
// Firestore エミュレータの管理者の権限で再現する。本番のビルドでは使わない。
const emulated = () => import.meta.env.VITE_FIREBASE_EMULATOR === "1";
const EMULATOR_CODE = "000000";

async function emulatorRequest(path: string, init?: RequestInit) {
  const project = db.app.options.projectId;
  const response = await fetch(
    `http://127.0.0.1:8080/v1/projects/${project}/databases/(default)/documents/${path}`,
    {
      ...init,
      headers: {
        Authorization: "Bearer owner",
        "Content-Type": "application/json",
      },
    },
  );
  return {
    status: response.status,
    body: response.status === 200 ? await response.json() : null,
  };
}

/** サーバー（TrustedDevices::curvePattern）と同じ。Rules が鍵の束と見比べる正規表現。 */
const curvePattern = (curve: string) =>
  curve.replaceAll("+", "\\+").replaceAll("/", "\\\\?/");

async function secretHashHex(uid: string, device: string, secret: string) {
  const bytes = new TextEncoder().encode(`rinowa-device-secret-v1:${uid}:${device}:${secret}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomSecretHex() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function emulatorTrust(uid: string, device: string, curve: string, ed25519: string) {
  const secret = randomSecretHex();
  const fields: Record<string, { stringValue?: string; timestampValue?: string; booleanValue?: boolean }> = {
    curve25519: { stringValue: curve },
    curvePattern: { stringValue: curvePattern(curve) },
    ed25519: { stringValue: ed25519 },
    ed25519Pattern: { stringValue: curvePattern(ed25519) },
    secretHash: { stringValue: await secretHashHex(uid, device, secret) },
    verifiedAt: { timestampValue: new Date().toISOString() },
    revoked: { booleanValue: false },
    label: { stringValue: deviceLabel() },
    platform: { stringValue: "web" },
  };
  const mask = Object.keys(fields)
    .map((field) => `updateMask.fieldPaths=${field}`)
    .join("&");
  const { status } = await emulatorRequest(
    `users/${uid}/trustedDevices/${device}?${mask}`,
    {
      method: "PATCH",
      body: JSON.stringify({ fields }),
    },
  );
  if (status !== 200) throw new Error("emulator-trust-failed");
  return secret;
}

async function emulatorStatus(uid: string, device: string, curve: string, ed25519: string): Promise<StatusResult> {
  const stored = await emulatorRequest(`users/${uid}/trustedDevices/${device}`);
  if (stored.status === 200) {
    const ok =
      stored.body.fields?.revoked?.booleanValue !== true &&
      stored.body.fields?.curve25519?.stringValue === curve &&
      stored.body.fields?.ed25519?.stringValue === ed25519;
    return { verified: ok };
  }
  const any = await emulatorRequest(`users/${uid}/trustedDevices?pageSize=1`);
  if (any.body?.documents?.length) return { verified: false };
  const secret = await emulatorTrust(uid, device, curve, ed25519);
  return { verified: true, secret };
}

async function emulatorTrustedWithSecret(uid: string, device: string, curve: string, secret: string) {
  if (!/^[0-9a-f]{64}$/.test(secret)) return false;
  const stored = await emulatorRequest(`users/${uid}/trustedDevices/${device}`);
  if (stored.status !== 200) return false;
  const fields = stored.body?.fields;
  if (fields?.revoked?.booleanValue === true) return false;
  if (fields?.curve25519?.stringValue !== curve) return false;
  const expected = fields?.secretHash?.stringValue ?? "";
  return expected !== "" && expected === (await secretHashHex(uid, device, secret));
}

async function emulatorList(uid: string, device: string, curve: string, secret: string) {
  if (!(await emulatorTrustedWithSecret(uid, device, curve, secret)))
    throw new DeviceVerificationError(403);
  const { body } = await emulatorRequest(`users/${uid}/trustedDevices?pageSize=100`);
  type Row = { name: string; fields?: Record<string, { stringValue?: string; booleanValue?: boolean; timestampValue?: string }> };
  return ((body?.documents ?? []) as Row[])
    .filter((row) => row.fields?.revoked?.booleanValue !== true)
    .map((row) => {
      const id = decodeURIComponent(row.name.split("/").pop() ?? "");
      return {
        device: id,
        label: row.fields?.label?.stringValue ?? "",
        platform: row.fields?.platform?.stringValue ?? "",
        verifiedAt: row.fields?.verifiedAt?.timestampValue ?? "",
        current: id === device,
      };
    })
    .sort((a, b) => b.verifiedAt.localeCompare(a.verifiedAt));
}

async function emulatorRevoke(uid: string, device: string, curve: string, target: string, secret: string) {
  if (!(await emulatorTrustedWithSecret(uid, device, curve, secret)) || target === device)
    throw new DeviceVerificationError(target === device ? 400 : 403);
  const mask = ["revoked", "revokedAt"].map((field) => `updateMask.fieldPaths=${field}`).join("&");
  await emulatorRequest(`users/${uid}/trustedDevices/${target}?${mask}`, {
    method: "PATCH",
    body: JSON.stringify({
      fields: {
        revoked: { booleanValue: true },
        revokedAt: { timestampValue: new Date().toISOString() },
      },
    }),
  });
  await emulatorRequest(`users/${uid}/cryptoDevices/${target}`, { method: "DELETE" });
  return true;
}

async function emulatorUnregisterPush(uid: string, device: string, curve: string, pushDevice: string, secret: string) {
  if (!(await emulatorTrustedWithSecret(uid, device, curve, secret)))
    throw new DeviceVerificationError(403);
  await emulatorRequest(`users/${uid}/devices/${encodeURIComponent(pushDevice)}`, { method: "DELETE" });
  return true;
}

async function emulatorSession(uid: string, device: string, curve: string, secret: string) {
  if (!(await emulatorTrustedWithSecret(uid, device, curve, secret)))
    throw new DeviceVerificationError(403);
  // エミュレータは、署名の無い JSON をそのまま受け付ける。
  return JSON.stringify({ uid, claims: { device } });
}

async function emulatorDeleteAccount(uid: string, device: string, curve: string, secret: string, proof: string) {
  if (!(await emulatorTrustedWithSecret(uid, device, curve, secret)))
    throw new DeviceVerificationError(403);
  const claims = JSON.parse(atob(proof.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));
  if (claims.firebase?.sign_in_provider === "custom" || claims.auth_time < Date.now() / 1000 - 900)
    throw new DeviceVerificationError(401);
  type DocRow = { name: string };
  const strip = (name: string) => name.split("/documents/")[1] ?? "";
  for (const col of ["cryptoDevices", "trustedDevices", "devices"]) {
    const { body } = await emulatorRequest(`users/${uid}/${col}?pageSize=100`);
    for (const row of (body?.documents ?? []) as DocRow[]) {
      const rel = strip(row.name);
      if (!rel) continue;
      if (col === "cryptoDevices") {
        const otks = await emulatorRequest(`${rel}/oneTimeKeys?pageSize=300`);
        for (const key of (otks.body?.documents ?? []) as DocRow[]) {
          const keyRel = strip(key.name);
          if (keyRel) await emulatorRequest(keyRel, { method: "DELETE" });
        }
      }
      await emulatorRequest(rel, { method: "DELETE" });
    }
  }
  const removed = await fetch(
    `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${db.app.options.projectId}/accounts:delete`,
    {
      method: "POST",
      headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
      body: JSON.stringify({ localId: uid }),
    },
  );
  if (!removed.ok) throw new DeviceVerificationError(removed.status);
}

// --- 本番 ------------------------------------------------------------------

/** 確認済みの端末の一覧。合言葉を持つ確認済みの端末からしか見られない。 */
export async function listDevices(user: User, device: string, curve25519: string, secret = "") {
  if (emulated()) return emulatorList(user.uid, device, curve25519, secret);
  return (
    await call<{ devices: TrustedDevice[] }>(user, {
      kind: "list",
      device,
      curve25519,
      ...(secret ? { secret } : {}),
    })
  ).devices;
}

/**
 * 別の端末を取り消す。その端末の暗号鍵が消え、新しいメッセージの鍵が渡らなくなる。
 * 取り消された端末は、次に開いたときにメールの認証コードが要る。
 */
export async function revokeDevice(user: User, device: string, curve25519: string, target: string, secret = "") {
  if (emulated()) return emulatorRevoke(user.uid, device, curve25519, target, secret);
  return (
    await call<{ revoked: boolean }>(user, {
      kind: "revoke",
      device,
      curve25519,
      target,
      ...(secret ? { secret } : {}),
    })
  ).revoked;
}

/** 通知登録（FCM トークン）をサーバー経由で削除する。 */
export async function unregisterPushDevice(
  user: User,
  device: string,
  curve25519: string,
  pushDevice: string,
  secret = "",
) {
  if (emulated()) return emulatorUnregisterPush(user.uid, device, curve25519, pushDevice, secret);
  return (
    await call<{ removed: boolean }>(user, {
      kind: "unregister-push",
      device,
      curve25519,
      pushDevice,
      ...(secret ? { secret } : {}),
    })
  ).removed;
}

/**
 * この端末の印が入ったログインの証明（カスタムトークン）を受け取る。合言葉を持つ確認済みの端末にだけ渡される。
 * パスワードで直接ログインした証明には印が無く、Rules もサーバーも断る。
 */
export async function openDeviceSession(user: User, device: string, curve25519: string, secret: string) {
  if (emulated()) return emulatorSession(user.uid, device, curve25519, secret);
  return (await call<{ token: string }>(user, { kind: "session", device, curve25519, secret })).token;
}

/**
 * 退会の最後。端末の鍵・確認済みの記録・通知登録と、アカウント本体をサーバーが消す。
 * [proof] は、たった今の本人確認で得た証明。合言葉と両方そろわないと消せない。
 */
export async function deleteAccount(
  user: User,
  device: string,
  curve25519: string,
  secret: string,
  proof: string,
) {
  if (emulated()) return emulatorDeleteAccount(user.uid, device, curve25519, secret, proof);
  await call(user, { kind: "delete-account", device, curve25519, secret }, proof);
}

/**
 * この端末が確認済みか。サーバーが答える（最初の端末なら自動発行の合言葉も返す）。
 */
export async function checkDeviceStatus(
  user: User,
  device: string,
  curve25519: string,
  ed25519: string,
): Promise<StatusResult> {
  if (emulated()) return emulatorStatus(user.uid, device, curve25519, ed25519);
  const reply = await call<{ verified: boolean; secret?: string }>(user, {
    kind: "status",
    device,
    curve25519,
    ed25519,
    label: deviceLabel(),
    platform: "web",
  });
  return reply.secret ? { verified: reply.verified, secret: reply.secret } : { verified: reply.verified };
}

export async function deviceStatus(
  user: User,
  device: string,
  curve25519: string,
  ed25519: string,
) {
  return (await checkDeviceStatus(user, device, curve25519, ed25519)).verified;
}

/** 登録メールへ6桁のコードを送らせる。返すのは次に送れるまでの秒数。 */
export async function requestDeviceCode(
  user: User,
  device: string,
  curve25519: string,
) {
  if (emulated()) return 60;
  const reply = await call<{ retryAfter?: number }>(user, {
    kind: "request",
    device,
    curve25519,
  });
  return reply.retryAfter ?? 60;
}

export async function verifyDeviceCode(
  user: User,
  device: string,
  curve25519: string,
  code: string,
  ed25519: string,
): Promise<VerifyResult> {
  if (emulated()) {
    if (code !== EMULATOR_CODE) return { verified: false, reason: "wrong" };
    const secret = await emulatorTrust(user.uid, device, curve25519, ed25519);
    return { verified: true, secret };
  }
  const reply = await call<{ verified: boolean; secret?: string; reason?: string }>(user, {
    kind: "verify",
    device,
    curve25519,
    ed25519,
    code,
    label: deviceLabel(),
    platform: "web",
  });
  return reply.verified
    ? reply.secret
      ? { verified: true, secret: reply.secret }
      : { verified: true }
    : {
        verified: false,
        reason:
          (reply.reason as "wrong" | "expired" | "locked" | "none") || "wrong",
      };
}
