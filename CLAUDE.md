# Rinowa — working notes for Claude Code

Read [docs/PRODUCT_VISION.md](docs/PRODUCT_VISION.md) and
**[docs/PRIVACY_PRINCIPLES.md](docs/PRIVACY_PRINCIPLES.md)** before changing anything.

## Hard rules

- **Never** add a way for message bodies to reach analytics, logs, crash reports, or any
  admin surface. `:core:analytics` has no `String` parameter type; do not add one.
- **Never** design custom cryptography.
- **Never** declare UI, animation, or haptics "done" from a desk. They are done when the
  developer has felt them on the Pixel and said so.

## Machine setup (this Windows on ARM64 box)

| Tool | Location |
|---|---|
| JDK | `C:\Program Files\Microsoft\jdk-25.0.4.7-hotspot` |
| Android SDK | `C:\Android\Sdk` |
| Gradle (bootstrap) | `C:\Gradle\gradle-9.7.0` |
| Project | `D:\dev\rinowa\echo` |

`JAVA_HOME`, `ANDROID_HOME` and PATH entries are set at user scope.
`org.gradle.java.home` is set in `C:\Users\yukii\.gradle\gradle.properties`.

### The project must stay on an ASCII path

AGP refuses to build when the project path contains non-ASCII characters. The project
therefore lives at `D:\dev\rinowa\echo`, with the keys and other working folders beside it
under `D:\dev\rinowa\`. **Do not move it to a path with non-ASCII characters.**

### Windows ARM64 notes

- The Android **emulator is not usable** here. Develop against the Pixel over adb.
  This suits the project anyway: haptics can only be judged on real hardware.
- `aapt2` / `d8` run under x64 emulation, so builds are slower than on x64 hardware.

## Build and run

```bash
cd /d/dev/rinowa/echo/android && ./gradlew installDebug
```

```bash
cd /d/dev/rinowa/echo/android && ./gradlew testDebugUnitTest
```

Launch on device:

```bash
adb shell am start -n blog.nextlab.echo.debug/blog.nextlab.echo.MainActivity
```

Screenshot:

```bash
adb shell screencap -p /sdcard/s.png && adb pull /sdcard/s.png
```

## Versions

Deliberately the latest stable of everything (the developer asked for this):
Gradle 9.7.0, AGP 9.3.1, Kotlin 2.4.10, JDK 25, compileSdk/targetSdk 37, minSdk 26,
Compose BOM 2026.08.00.

Two things that are easy to get wrong:

- **AGP 9 has built-in Kotlin.** The `org.jetbrains.kotlin.android` plugin must NOT be
  applied — AGP fails the build if it is. `org.jetbrains.kotlin.plugin.compose` is still
  required wherever `buildFeatures.compose = true`.
- AGP 9.3.1 bundles KGP 2.2.10. The root `build.gradle.kts` raises it to 2.4.10 through a
  `buildscript` classpath entry. Keep the Compose Compiler plugin on the same version.

## Module layout

| Module | Contains |
|---|---|
| `:core:haptics` | The haptic design system. `HapticTokens.kt` is the tuning table |
| `:core:designsystem` | Colours, type, motion, swipe geometry |
| `:core:analytics` | Event schema. Privacy enforced by types |
| `:app` | Screens |

## Tuning haptics

All haptic numbers live in
`android/core/haptics/src/main/java/blog/nextlab/echo/core/haptics/HapticTokens.kt`.
Nothing else in the app contains a haptic magic number.

Loop: the developer feels a token in **Haptic Lab** (ripple icon, top right of the chat
list) → says what is wrong → change one number → `./gradlew installDebug`.
Keep [docs/HAPTIC_DESIGN.md](docs/HAPTIC_DESIGN.md) in sync when values change.

Measured on the Pixel 10 (API 37): the envelope engine's minimum control-point duration
is **20 ms**, so a 2-point envelope cannot be shorter than 40 ms. Short, instantaneous
tokens are therefore capped at the primitive tier via `HapticSpec.preferredMaxTier`.
The top tier is not automatically the best tier.

## A trap that already cost one round

Never put `pointerInput` on a node that the same gesture translates. Pointer positions are
reported relative to that node, so the drag subtracts itself and the element tracks at half
finger speed while oscillating around the equilibrium — it looks like the bubble is drawn
twice, and the oscillation re-crosses the threshold so the haptic fires more than once.
Attach the gesture to the stationary container and move a child.

`DebugAnalytics` makes this kind of thing measurable without adding logging:

```bash
adb logcat -c && adb shell input swipe 150 1083 560 1083 1200 && adb logcat -d | grep RinowaAnalytics
```

Compare `time_to_threshold_ms` against what the geometry predicts. Guessing at gesture bugs
from a screenshot does not work; the timings say plainly whether it is right.

## Sharing the Pixel with four other agents

One device, five agents. Read
`C:\Users\yukii\Documents\Codex\2026-07-22\new-chat\shared-context\DEVICE-LOCK.md`
before any adb command — `gradlew installDebug` counts, it runs adb underneath.

The lock is `shared-context\device-lock.txt`. Absent means free. **Claim it as
`OWNER=echo`**, not `claude`: several of the five run on Claude, so a lock reading
`claude` tells nobody whose it is. Release it the moment you stop, and verify the
delete before saying it is released.

Before injecting taps, screenshot first and confirm Rinowa is actually on screen. Reusing
coordinates from an earlier run once landed a tap in the owner's private Instagram
conversation, because they had picked the phone up in the meantime.

## Every change ends in outputs/

**Installing to a phone is not shipping.** Bump `versionName` and run
`tools/release.ps1` for every batch of work, so `outputs/<version>/` holds the release
APK, the debug APK, the source zip and hand-written release notes.

This was ignored for four days. Everything from 0.17.1 onward — the sealed envelope,
encrypted media, video, sealed call signalling, backup, the whole viewer rework — went
straight to two phones over adb and existed **nowhere else**. `outputs/` said 0.17.1,
and so did STATE.md, which is stamped from the same number. The record of what exists was
four days behind what existed, and the only reason anybody found out is that the owner
asked.

A version number that does not move is not "no release yet". It is a wrong answer to
"what is in this build", given confidently.

## Every release ships immediately, and every batch of work is pushed

Android and Web run like a canary channel: a finished build is published at once.

- Android: write `outputs/<version>/RELEASE-<version>.md` (and `UPDATE-NOTES.txt`, shown in the
  app), then run `tools/release.ps1`. It runs the unit tests, builds, publishes through
  `tools/publish.sh`, and commits and pushes. `-NoPublish` builds only.
- Web: `web/deploy.ps1` deploys, announces, then commits and pushes.
- Anything else worth keeping (server, rules, docs, tools): `tools/save.ps1 -Message "..."`
  before ending the session.

The GitHub repository is **public**. `tools/save.ps1` scans what is about to be pushed and
stops on a hit; do not bypass it with a bare `git push`. Server addresses and logins stay in
`tools/deploy.local.json`.

## Delivering a build

After every `tools/release.ps1` run, **attach the files in the conversation** — the
release APK, the source zip, and the release notes (not the debug APK; the owner does not
want it). Writing the path and
expecting them to be fetched from disk is not delivery; the owner asked for the files
themselves, every time.

## Never put a translucent fill straight on top of an elevation shadow

Android tessellates shadow geometry into a polygon. Behind an opaque fill nobody sees it;
behind a partly transparent one it shows through as a faceted silhouette inside the
element — an octagon inside a circular button, in the case that found this.

Fade by mixing toward the page colour (`lerp(background, accent, amount)`), not by
lowering alpha. Same appearance, nothing behind it to reveal. This matters throughout the
glass work, where shadows and translucency sit close together by design.

## Refresh rate

Panels run from 1 Hz to 144 Hz and change rate while the app runs. **Never hardcode a
rate or a frame budget** — derive it from `RinowaRefreshRate.read()`. Never drive anything
off a frame count; animations must be time-based so 1 Hz does not stall them and 144 Hz
does not speed them up.

Ask for a high rate only on what is moving, via `Modifier.preferHighFrameRate(active)`.
Holding the panel high while someone reads a message spends their battery for nothing.

Measured on the Pixel 10 while scrolling: total frame 90th percentile 11–12 ms against an
8.33 ms budget, but **GPU 99th percentile is only 2 ms**. The bottleneck is the UI thread,
not the GPU — which matters when judging whether a GPU-heavy effect can be afforded.

## Signing

The release keystore lives outside the repo at `D:\dev\rinowa\echo-keys\echo-release.jks`, with
its password in `android/keystore.properties` (gitignored, never committed). Losing
either means the app can never be updated again — see [docs/SIGNING.md](docs/SIGNING.md).

`tools/release.ps1` scans the finished source zip for secrets and destroys it if any are
found. That guard exists because an exclusion list alone already failed once.

## Current phase

Android and Web/PWA implement cloud messaging, E2EE, media, calls and backups. Native iOS is a UI/core prototype without production services. Public Beta gates remain open.
See [docs/CURRENT_STATUS.md](docs/CURRENT_STATUS.md). Prototype 0 restrictions are historical; Android and Web development are already authorized.
