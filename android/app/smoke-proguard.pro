# AndroidJUnitRunner references tracing classes removed from its APK as app duplicates.
# Keep only test infrastructure; do not weaken production SDK/JNI shrink rules.
-keep class androidx.tracing.** { *; }
# Runner's storage helper uses Kotlin facades that R8 inlines out of the app.
-keep class kotlin.** { *; }
# 試験の APK から直接呼ぶクラス。R8 はアプリの中からの参照しか見ないので、消すか名前を変えてしまう。
-keep class net.rinowa.app.** { *; }
-keep class kotlinx.coroutines.** { *; }
-keep class androidx.media3.** { *; }
-keep class com.google.firebase.firestore.FirebaseFirestore { *; }
-keep class com.google.firebase.FirebaseApp { *; }
-keep class com.google.firebase.FirebaseOptions { *; }
-keep class com.google.firebase.FirebaseOptions$Builder { *; }
