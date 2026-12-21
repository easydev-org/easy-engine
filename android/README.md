# easy-engine Android shell

A thin WebView container for the easy-engine web app (arm64-v8a only).

- Loads the remote site `https://easy-game.sandbox.fenjin.org/shell.html` (override by long-press / Menu key / `am start -d <url>`).
- Ships the web app in `app/src/main/assets/public` as an offline fallback (served from a virtual `https://appassets.androidplatform.net` origin when the remote site fails).
- Immersive landscape full-screen (status/navigation bars hidden), keep-screen-on, WebGL, hardware acceleration, back handling (game → library → exit).
- Because all game content is remote, updates to the web app appear in the installed app without rebuilding the APK.

## Build

Requires JDK 17+ and Android SDK (platform 36, build-tools 35).

```bash
export ANDROID_HOME=/path/to/android-sdk
gradle assembleRelease
# -> app/build/outputs/apk/release/app-release.apk
```

Signing uses `keystore/easy-engine.jks` (alias `easyengine`, password from `EASY_KEYSTORE_PASS`, default `easyengine123`). Keep this keystore: future APKs must be signed with the same key to upgrade an installed copy.

## Refresh the bundled offline copy

The offline assets are a copy of `../examples/ts-games` (built by `engine-ts/build-demos.sh`):

```bash
rm -rf app/src/main/assets/public && cp -r ../examples/ts-games app/src/main/assets/public
```
