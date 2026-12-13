package blog.nextlab.echo.data

import android.database.sqlite.SQLiteDatabase

/** この PRAGMA は行を返すので、対応する Android の版では execSQL が受け付けない。 */
internal fun SQLiteDatabase.enableSecureDeletion() {
    rawQuery("PRAGMA secure_delete=ON", null).use { result ->
        check(result.moveToFirst() && result.getInt(0) == 1) { "secure_delete_not_enabled" }
    }
}
