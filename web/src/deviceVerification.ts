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

export type VerifyResult =
  | { verified: true }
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

async function call<T>(user: User, body: Record<string, string>): Promise<T> {
  // 通信が悪くても、起動をいつまでも止めない。
  const response = await fetch("/device-verify.php", {
    method: "POST",
    signal: AbortSignal.timeout(12000),
    headers: {
      ...(await appCheckHeaders()),
      "Content-Type": "application/json",
      "X-Requested-With": "XmlHttpRequest",
      Authorization: `Bearer ${await user.getIdToken()}`,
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

async function emulatorTrust(uid: string, device: string, curve: string, ed25519 = "") {
  const fields: Record<string, { stringValue?: string; timestampValue?: string; booleanValue?: boolean }> = {
    curve25519: { stringValue: curve },
    curvePattern: { stringValue: curvePattern(curve) },
    verifiedAt: { timestampValue: new Date().toISOString() },
    revoked: { booleanValue: false },
    label: { stringValue: deviceLabel() },
    platform: { stringValue: "web" },
  };
  if (ed25519) {
    fields.ed25519 = { stringValue: ed25519 };
    fields.ed25519Pattern = { stringValue: curvePattern(ed25519) };
  }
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
}

async function emulatorStatus(uid: string, device: string, curve: string, ed25519 = "") {
  const stored = await emulatorRequest(`users/${uid}/trustedDevices/${device}`);
  if (stored.status === 200)
    return (
      stored.body.fields?.revoked?.booleanValue !== true &&
      stored.body.fields?.curve25519?.stringValue === curve &&
      (!ed25519 || !stored.body.fields?.ed25519?.stringValue || stored.body.fields.ed25519.stringValue === ed25519)
    );
  const any = await emulatorRequest(`users/${uid}/trustedDevices?pageSize=1`);
  if (any.body?.documents?.length) return false;
  await emulatorTrust(uid, device, curve, ed25519);
  return true;
}

async function emulatorList(uid: string, device: string, curve: string) {
  if (!(await emulatorStatus(uid, device, curve)))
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

async function emulatorRevoke(uid: string, device: string, curve: string, target: string) {
  if (!(await emulatorStatus(uid, device, curve)) || target === device)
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

// --- 本番 ------------------------------------------------------------------

/** 確認済みの端末の一覧。確認済みの端末からしか見られない。 */
export async function listDevices(user: User, device: string, curve25519: string) {
  if (emulated()) return emulatorList(user.uid, device, curve25519);
  return (
    await call<{ devices: TrustedDevice[] }>(user, { kind: "list", device, curve25519 })
  ).devices;
}

/**
 * 別の端末を取り消す。その端末の暗号鍵が消え、新しいメッセージの鍵が渡らなくなる。
 * 取り消された端末は、次に開いたときにメールの認証コードが要る。
 */
export async function revokeDevice(user: User, device: string, curve25519: string, target: string) {
  if (emulated()) return emulatorRevoke(user.uid, device, curve25519, target);
  return (
    await call<{ revoked: boolean }>(user, { kind: "revoke", device, curve25519, target })
  ).revoked;
}

/**
 * この端末が確認済みか。サーバーが答える。
 * このアカウントで最初の端末は、守る相手がいないので、サーバーがその場で確認済みにする。
 */
export async function deviceStatus(
  user: User,
  device: string,
  curve25519: string,
  ed25519 = "",
) {
  if (emulated()) return emulatorStatus(user.uid, device, curve25519, ed25519);
  return (
    await call<{ verified: boolean }>(user, {
      kind: "status",
      device,
      curve25519,
      ...(ed25519 ? { ed25519 } : {}),
      label: deviceLabel(),
      platform: "web",
    })
  ).verified;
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
  ed25519 = "",
): Promise<VerifyResult> {
  if (emulated()) {
    if (code !== EMULATOR_CODE) return { verified: false, reason: "wrong" };
    await emulatorTrust(user.uid, device, curve25519, ed25519);
    return { verified: true };
  }
  const reply = await call<{ verified: boolean; reason?: string }>(user, {
    kind: "verify",
    device,
    curve25519,
    ...(ed25519 ? { ed25519 } : {}),
    code,
    label: deviceLabel(),
    platform: "web",
  });
  return reply.verified
    ? { verified: true }
    : {
        verified: false,
        reason:
          (reply.reason as "wrong" | "expired" | "locked" | "none") || "wrong",
      };
}
