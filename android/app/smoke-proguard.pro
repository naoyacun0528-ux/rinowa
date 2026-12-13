# AndroidJUnitRunner references tracing classes removed from its APK as app duplicates.
# Keep only test infrastructure; do not weaken production SDK/JNI shrink rules.
-keep class androidx.tracing.** { *; }
# Runner's storage helper uses Kotlin facades that R8 inlines out of the app.
-keep class kotlin.** { *; }
