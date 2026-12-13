/** 通信がうまくいかなかったときの、利用者に見せる言葉。 */
const SLOW = "通信が時間内に終わりませんでした。電波の良い場所で、もう一度お試しください。";
const OFFLINE = "通信できませんでした。接続を確認して、もう一度お試しください。";

/**
 * ブラウザが出す英語の文面（"signal is aborted without reason"、"Failed to fetch" など）を日本語にする。
 * 自分で書いた日本語の文面はそのまま通し、英語だけの文面は出さない。
 */
export function friendlyMessage(error: unknown, fallback = ""): string {
  const name = (error as { name?: string } | null)?.name ?? "";
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (name === "AbortError" || name === "TimeoutError" || /\babort(ed)?\b|timed? ?out/i.test(text)) return SLOW;
  if (/failed to fetch|load failed|networkerror|network request failed|network error/i.test(text)) return OFFLINE;
  if (/[^\x00-\x7f]/.test(text)) return text;
  return fallback || "うまくいきませんでした。もう一度お試しください。";
}
