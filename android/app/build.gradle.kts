import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// Google Services のプラグインは、設定ファイルが無いときや applicationId と合わないときに
// ビルドそのものを失敗させる。ファイルがあるときだけ使えば、設定を持たない人でもビルドでき、
// applicationId を変えても Firebase 側が追いつくまでビルドが止まらない。
// ファイルを置いた時点で Firebase が有効になる。
val ciReleaseTests = providers.gradleProperty("ciReleaseTests").orNull == "true"
val firebaseConfigured = !ciReleaseTests && listOf(
    "google-services.json",
    "src/debug/google-services.json",
    "src/release/google-services.json",
).any { file(it).exists() }

if (firebaseConfigured) {
    apply(plugin = "com.google.gms.google-services")
} else {
    logger.lifecycle("Firebase: no google-services.json found, Google Services plugin skipped")
}

// リリースの署名。keystore.properties はこの機械だけのもので git に入れない。鍵そのものも
// 誤って入れないよう、リポジトリの外に置く。ファイルが無いとき（新しく取得したときや、
// 公開したソースの zip）は、失敗させずに署名なしでビルドする。誰でもビルドできるように。
val keystorePropertiesFile = rootProject.file("keystore.properties")
val keystoreProperties = Properties().apply {
    if (keystorePropertiesFile.exists()) {
        keystorePropertiesFile.inputStream().use { load(it) }
    }
}
// CI は縮小済みの本物のリリース版を試す。この明示的な切り替えで本番の鍵は使わない。
val ciEmulator = providers.gradleProperty("ciEmulator").orNull == "true"
// 本物の APK の登録と、全クライアントへの配布を確かめてから有効にする。
val appCheckEnabled = providers.gradleProperty("appCheckEnabled").orNull == "true"
// アプリ内更新（APK を取って自分で入れる）。Google Play の規約は Play 以外からの自己更新を禁じているので、
// Play で配るビルドは -PinAppUpdate=false で作る。権限も一緒に外れる（下の manifestPlaceholders）。
val inAppUpdate = providers.gradleProperty("inAppUpdate").orNull != "false"

android {
    namespace = "net.rinowa.app"
    compileSdk = 37

    defaultConfig {
        applicationId = "net.rinowa.app"
        // Android 8.0 (2017年8月)。24 から上げた。
        //
        // 24 のままだと、着信通知のチャンネルを作る処理（NotificationChannel は
        // API 26 以上）がバージョンの確認なしで呼ばれていて、**Android 7 の端末では
        // 着信が来た瞬間に落ちる**。同種のものが27箇所あった。
        //
        // 全部に if (SDK_INT >= O) を書く手もあるが、それは「動かす当てのない端末
        // 向けの分岐」を27個抱えるということ。切ったのは2016年8月以前の端末で、
        // 世界のシェアで2%程度。
        minSdk = 26
        targetSdk = 37
        // 版の付け方: 修正や小さな追加は末尾を上げる（0.1.0 → 0.1.1）。
        // 大きな新機能は真ん中を上げる（0.1.x → 0.2.0）。outputs/README.md と合わせること。
        versionCode = 157
        versionName = "0.29.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("boolean", "APP_CHECK_ENABLED", appCheckEnabled.toString())
        buildConfigField("boolean", "IN_APP_UPDATE", inAppUpdate.toString())
        // 外すときは、すでに宣言している別の権限に置き換える（同じ権限の重複は1つにまとめられる）。
        manifestPlaceholders["installPermission"] =
            if (inAppUpdate) "android.permission.REQUEST_INSTALL_PACKAGES" else "android.permission.ACCESS_NETWORK_STATE"
        // これが無いと、USER_ACTION_NOT_REQUIRED を指定しても Android は黙って確認の画面を挟む。
        manifestPlaceholders["silentUpdatePermission"] =
            if (inAppUpdate) "android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION"
            else "android.permission.ACCESS_NETWORK_STATE"
        if (!firebaseConfigured) resValue("string", "default_web_client_id", "000000000000-fixture.apps.googleusercontent.com")
    }

    signingConfigs {
        if (keystorePropertiesFile.exists()) {
            create("release") {
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
            // WebRTC は4種類の ABI 向けのネイティブライブラリを持ち、APK の大半を占める。試験用の版は
            // 変更のたびにモバイル回線で落とすが、試験の端末はすべて arm64 なので、残り3つは
            // 35MB の無駄。リリースは App Bundle にするまで全部を含める。
            ndk { abiFilters += if (ciEmulator) "x86_64" else "arm64-v8a" }
        }
        release {
            // ネイティブの簡易試験は、入っているアカウントや本番の Firebase から切り離す。
            if (ciReleaseTests) applicationIdSuffix = ".smoke"
            signingConfig = if (ciReleaseTests) signingConfigs.getByName("debug") else signingConfigs.findByName("release")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (ciReleaseTests) proguardFiles("smoke-proguard.pro")
        }
    }
    testBuildType = if (ciReleaseTests) "release" else "debug"

    // 組み込みの Kotlin では、kotlin.compilerOptions.jvmTarget の既定は targetCompatibility。
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    /**
     * 種類（ABI）ごとの APK と、どれでも動く APK を作る。
     *
     * ## なぜ分けるか
     *
     * Play なら端末に要る分だけを配るので、この問題は見えない。**Rinowa は URL からファイルで配る**ので、
     * 実際に落とされるのはどれでも動く APK になる。ネイティブライブラリが4種類入っていて、
     * 端末が使うのはそのうち1つだけ。
     *
     * E2EE を入れてネイティブの部分がおよそ倍になり、差が無視できなくなった。1種類なら
     * 14.6MB → 33.5MB だが、どれでも動く版は 44.7MB → 120.3MB。**ただの無駄だった大きさが、
     * 落とさない理由になった。**
     *
     * どれでも動く APK も残す。確かめていない端末に渡すときに要るため。公開の作業では arm64 を選ぶ。
     */
    splits {
        abi {
            isEnable = !ciEmulator
            reset()
            include("arm64-v8a", "armeabi-v7a", "x86_64")
            isUniversalApk = true
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
        resValues = true
    }
}

dependencies {
    implementation(project(":core:designsystem"))
    implementation(project(":core:haptics"))
    implementation(project(":core:analytics"))
    implementation(project(":core:model"))
    implementation(project(":core:wire"))

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.kotlinx.collections.immutable)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.androidx.work.runtime)

    // Firebase。版は BoM で決める。Analytics がまだ無い理由は libs.versions.toml を参照。
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.auth)
    implementation(libs.firebase.firestore)
    implementation(libs.firebase.analytics)
    implementation(libs.firebase.messaging)
    implementation(libs.firebase.appcheck)
    releaseImplementation(libs.firebase.appcheck.playintegrity)
    debugImplementation(libs.firebase.appcheck.debug)

    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services)
    implementation(libs.googleid)
    implementation(libs.play.services.base)
    implementation(libs.play.services.nearby)
    implementation(libs.play.services.auth)
    implementation(libs.kotlinx.coroutines.play.services)
    implementation(libs.coil.compose)
    implementation(libs.androidx.exifinterface)
    implementation(libs.webrtc)
    // E2EE。Matrix の Rust 暗号 SDK（Olm/Megolm）。Apache-2.0、既製 AAR。
    // 採用理由と実測は docs/RESEARCH_E2EE.md §2.4。
    implementation(libs.matrix.crypto)
    implementation(libs.tink)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.ui)
    implementation(libs.media3.transformer)
    implementation(libs.media3.effect)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.ui.tooling.preview)
    debugImplementation(libs.androidx.compose.ui.tooling)

    testImplementation(libs.junit)
    testImplementation(libs.json)
    // 本番依存へ入れず、Kotlin PSIで失敗を捨てるコードの構文を検査する。
    testImplementation("org.jetbrains.kotlin:kotlin-compiler-embeddable:${libs.versions.kotlin.get()}")
    // PSIの補助依存。既に検証済みの版へ揃え、別の古い推移依存を選ばせない。
    testImplementation("org.jetbrains.kotlin:kotlin-reflect:1.8.21")
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.core)
}

// 凍結ベクタの場所はテストの作業ディレクトリと切り離す。
tasks.withType<org.gradle.api.tasks.testing.Test>().configureEach {
    systemProperty("rinowa.research", rootProject.file("../research").absolutePath)
}
