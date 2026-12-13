import type { LocalSettings } from "./automaticBackup";

/** 利用者の操作で止めたときの設定。パスワードの控えは消し、復元できる保存の確認記録だけ残す。 */
export function stoppedSettings(previous: LocalSettings | null): LocalSettings {
  return {
    password: "",
    enabled: false,
    stopped: true,
    lastSaved: previous?.lastSaved ?? 0,
    verifiedAt: previous?.verifiedAt,
    deviceKey: previous?.deviceKey,
  };
}

/** 手動で保存したあとの設定。止めていれば止めたまま、そうでなければ以後は自動で保存する。 */
export function settingsAfterManualSave(
  previous: LocalSettings | null,
  password: string,
  now: number,
  deviceKey: string,
): LocalSettings {
  if (previous?.stopped)
    return { ...stoppedSettings(previous), lastSaved: now, verifiedAt: now, deviceKey };
  return { password, enabled: true, lastSaved: now, verifiedAt: now, deviceKey };
}
