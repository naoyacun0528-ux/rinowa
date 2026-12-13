package blog.nextlab.echo.backup

/** 直近3件と、保存のあった直近7日の日次世代。旧版の書庫は自動では消さない。 */
internal object BackupRetention {
    fun stale(items: List<DriveAppData.Item>, keep: Int = 3): List<DriveAppData.Item> {
        val current =
            items
                .filter { it.name.matches(Regex("^rinowa-v1-\\d+\\.backup$")) }
                .sortedByDescending { it.modifiedAtMs }
        val days = linkedSetOf<Long>()
        val retained = current.take(keep).mapTo(mutableSetOf()) { it.id }
        for (item in current) {
            if (item.modifiedAtMs <= 0) {
                retained.add(item.id)
                continue
            }
            val day = item.modifiedAtMs / 86_400_000L
            if (days.size < 7 && days.add(day)) retained.add(item.id)
        }
        return current.filter { it.id !in retained }
    }
}
