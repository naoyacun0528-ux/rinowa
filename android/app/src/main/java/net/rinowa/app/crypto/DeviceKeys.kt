package net.rinowa.app.crypto

/**
 * Matrix の device_keys の文字列。署名は特定のバイト列に付くので、組み立てはここ1か所で行う。
 *
 * 署名する側は canonical JSON（項目は名前順、空白なし）。公開する側の順番は firestore.rules が見ている。
 * ID と公開鍵（base64）は、JSON で逃がす文字を含まない。
 */
internal object DeviceKeys {
    private const val ALGORITHMS =
        """"algorithms":["m.olm.v1.curve25519-aes-sha2","m.megolm.v1.aes-sha2"]"""

    private fun body(device: String, curve: String, ed25519: String) =
        """$ALGORITHMS,"device_id":"$device","keys":{"curve25519:$device":"$curve","ed25519:$device":"$ed25519"}"""

    /** エンジンに署名させる文字列。 */
    fun unsigned(user: String, device: String, curve: String, ed25519: String): String =
        """{${body(device, curve, ed25519)},"user_id":"$user"}"""

    /** 公開する文字列。 */
    fun signed(user: String, device: String, curve: String, ed25519: String, signature: String): String =
        """{${body(device, curve, ed25519)},"signatures":{"$user":{"ed25519:$device":"$signature"}},"user_id":"$user"}"""
}
