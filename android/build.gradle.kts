// AGP 9 は Kotlin を内蔵しているので、org.jetbrains.kotlin.android のプラグインは要らない。
// AGP 9.3.1 に入っているのは KGP 2.2.10。ここで最新の安定版の Kotlin に上げる。
// 参考: https://developer.android.com/build/migrate-to-built-in-kotlin
buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:${libs.versions.kotlin.get()}")
    }
}

plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.google.services) apply false
}
