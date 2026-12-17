package net.rinowa.app.ui.search

import java.text.Normalizer
import java.util.Locale

/** 検索の照合。全角と半角、大文字と小文字、カタカナとひらがなを区別しない。 */
object SearchText {
    /** [origin] は、畳んだ後の各文字が元の何文字目から来たか。最後の1つは元の長さ。 */
    class Folded(val text: String, val origin: IntArray)

    fun fold(source: String): Folded {
        val out = StringBuilder(source.length)
        var origin = IntArray(source.length + 1)
        var index = 0
        while (index < source.length) {
            val point = source.codePointAt(index)
            val width = Character.charCount(point)
            val folded =
                Normalizer.normalize(source.substring(index, index + width), Normalizer.Form.NFKC)
                    .lowercase(Locale.ROOT)
            for (char in folded) {
                if (out.length + 1 >= origin.size) origin = origin.copyOf(origin.size * 2 + 8)
                origin[out.length] = index
                out.append(if (char in 'ァ'..'ヶ') char - 0x60 else char)
            }
            index += width
        }
        origin[out.length] = source.length
        return Folded(out.toString(), origin.copyOf(out.length + 1))
    }

    /** [source] の中で [query] に当たる範囲。位置は元の文字列のもの。 */
    fun ranges(source: String, query: String): List<IntRange> {
        val needle = fold(query.trim()).text
        if (needle.isEmpty()) return emptyList()
        val folded = fold(source)
        val found = ArrayList<IntRange>()
        var from = folded.text.indexOf(needle)
        while (from >= 0) {
            val start = folded.origin[from]
            var after = from + needle.length
            // 1文字が何文字にも開く字の途中で終わったら、その字の終わりまで含める。
            while (after < folded.text.length && folded.origin[after] == folded.origin[after - 1])
                after++
            found += start until folded.origin[after]
            from = folded.text.indexOf(needle, after)
        }
        return found
    }

    /** 一覧に出す抜粋。最初に当たった所の少し前から始める。 */
    fun snippet(source: String, query: String, lead: Int = 14): String {
        val flat = source.replace('\n', ' ')
        val first = ranges(flat, query).firstOrNull() ?: return flat
        if (first.first <= lead) return flat
        var cut = first.first - lead
        if (Character.isLowSurrogate(flat[cut])) cut--
        return "…" + flat.substring(cut)
    }
}
