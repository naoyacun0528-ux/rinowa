/**
 * フィードバックの匿名識別子。
 *
 * 一覧は全利用者から読めるため、生の uid を保存すると利用者の列挙に悪用される。
 * 投稿 ID を混ぜた SHA-256 を使い、firestore.rules の feedbackAuthorHash / feedbackVoteHash と揃える。
 */
async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function feedbackAuthorHash(feedbackId: string, uid: string): Promise<string> {
  return sha256Hex(`rinowa-feedback-author-v1:${feedbackId}:${uid}`);
}

export function feedbackVoteHash(feedbackId: string, uid: string): Promise<string> {
  return sha256Hex(`rinowa-feedback-vote-v1:${feedbackId}:${uid}`);
}
