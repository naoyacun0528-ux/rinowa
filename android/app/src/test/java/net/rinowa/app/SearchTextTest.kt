package net.rinowa.app

import net.rinowa.app.ui.search.SearchText
import org.junit.Assert.assertEquals
import org.junit.Test

class SearchTextTest {
    private fun hits(source: String, query: String) =
        SearchText.ranges(source, query).map { source.substring(it.first, it.last + 1) }

    @Test
    fun 全角と半角を区別しない() {
        assertEquals(listOf("１２１７"), hits("今日は１２１７です", "1217"))
        assertEquals(listOf("1217"), hits("code 1217", "１２１７"))
    }

    @Test
    fun カタカナとひらがなと大文字小文字を区別しない() {
        assertEquals(listOf("ラーメン"), hits("ラーメン食べた", "らーめん"))
        assertEquals(listOf("LINE"), hits("LINEで送る", "line"))
    }

    @Test
    fun 開く字でも位置がずれない() {
        assertEquals(listOf("駅"), hits("㍍先の駅", "駅"))
        assertEquals(listOf("㍍"), hits("あと㍍", "メート"))
    }

    @Test
    fun 複数当たる() {
        assertEquals(listOf("あい", "アイ"), hits("あいとアイ", "あい"))
    }

    @Test
    fun 空の語は何にも当たらない() {
        assertEquals(emptyList<String>(), hits("何か", "   "))
    }

    @Test
    fun 抜粋は当たった所の近くから始める() {
        val long = "あ".repeat(60) + "ラーメン"
        assertEquals("…" + "あ".repeat(14) + "ラーメン", SearchText.snippet(long, "らーめん"))
    }
}
