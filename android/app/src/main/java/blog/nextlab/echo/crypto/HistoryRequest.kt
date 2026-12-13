package blog.nextlab.echo.crypto

/** 履歴を求めてきた端末。端末IDと公開鍵の組で見分け、どちらかが違えば別の端末として扱う。 */
data class HistoryRequest(val device: String, val request: String, val curve: String)
