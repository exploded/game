# The Investor Project apps

The iPhone and Android apps are a [Capacitor](https://capacitorjs.com) 8
shell. Each loads `https://investorproject.au` in a WebView, so the site is
the only front end and a deploy updates the apps too. The shell adds:

- **Links that open the app.** Sign-in, invite, game and Learn links open in
  the app, through iOS universal links and Android App Links. The site serves
  the association files (`internal/handler/app.go`).
- **Push notifications.** iPhones are sent to through Apple directly (APNs),
  so there's no Firebase code on iOS. Android uses Firebase Cloud Messaging
  (`internal/push`).
- **The phone's share sheet** for "Share my result", "Add to calendar" and
  Export My Data.
- **An optional Face ID / fingerprint lock**, turned on under This phone in
  Settings.
- **Other sites open over the app.** News, YouTube and the like open in the
  in-app browser.
- **Android's back button** goes back through pages.
- **An offline page** (`www/offline.html`).

The native extras are driven from the site by `static/js/native.js`, which
`base.html` loads only on pages from the app. The apps add
`InvestorProjectApp/<version> (ios|android)` to the user agent, and
`appPlatform` reads it. Nothing here bundles the site's pages.

## Layout

| Path | What |
|---|---|
| `capacitor.config.json` | App ID `au.investorproject.app`, the site URL, user agent, splash and status bar |
| `www/` | Only the offline page (`index.html` is a copy, which Capacitor requires) |
| `android/`, `ios/` | The native projects. Edit them, but keep changes small: `npx cap sync` rewrites the plugin lists |
| `assets/` | Icon and splash sources, from `docs/brand/render-app-icons.ps1` |

Native settings made by hand, which keep the app linked to the site:

- Android: the App Links intent filter and `POST_NOTIFICATIONS` in
  `android/app/src/main/AndroidManifest.xml`. Its paths must match
  `appLinkPaths` in `internal/handler/app.go`.
- iOS: `ios/App/App/App.entitlements` sets push and
  `applinks:investorproject.au`. `AppDelegate.swift` passes the APNs token to
  the push plugin. `Info.plist` holds the Face ID wording and the encryption
  exemption.

Package versions are pinned exactly, each one at least two weeks old when
added. Update them deliberately (`npm view <pkg> time`), then run
`npx cap sync`.

## Build

Install once with `npm install` in `app/`. After changing the config or
plugins, run `npx cap sync`.

**Android** builds on Windows. It needs [Android Studio](https://developer.android.com/studio),
which brings the SDK, and Java 21.

1. Run `npx cap open android`, then use Run in Android Studio, or run
   `cd android; ./gradlew assembleDebug`.
2. To try the app against a local server, temporarily set `server.url` in
   `capacitor.config.json` to `http://10.0.2.2:8999` for the emulator, and
   add `"cleartext": true`. Run `npx cap sync android`. Never commit that
   change.
3. To test App Links, run
   `adb shell am start -a android.intent.action.VIEW -d "https://investorproject.au/games/1"`.

**iOS** builds need a Mac with Xcode. Until there is one, the **Phone apps**
workflow (`.github/workflows/app.yml`) does two things on every change to
`app/`: it builds for the simulator, and it keeps an Android debug APK as an
artifact. Signed builds need Consortium's Apple account (see Release).

**Icons and splash**: run `node docs/brand/logo.mjs`, then
`pwsh docs/brand/render-app-icons.ps1`. The iOS icon is saved without an
alpha channel, because the App Store refuses icons that have one.

## Server settings

These go in the server's `.env`. The README's table lists them all.

- `APPLE_TEAM_ID`, plus `APP_BUNDLE_ID` if it isn't the default. This turns
  on `/.well-known/apple-app-site-association`.
- `ANDROID_CERT_SHA256`: Play's app signing key fingerprint (Play Console >
  App integrity), plus the upload key's for sideloaded test builds. This
  turns on `/.well-known/assetlinks.json`.
- `APNS_KEY_FILE` (the `.p8` path, readable only by `www-data`) and
  `APNS_KEY_ID` turn on iPhone push. Set `APNS_SANDBOX=1` only on a dev
  server used with Xcode builds.
- `FCM_SERVICE_ACCOUNT_FILE`: a Firebase service account's JSON key. This
  turns on Android push. The app also needs that Firebase project's
  `google-services.json` in `android/app/`. It isn't secret, but keep it out
  of git anyway, and put it in CI's secrets.
- `APP_REVIEW_EMAIL` and `APP_REVIEW_CODE`: the store reviewers' account and
  fixed 6-digit code.

## Release (once the accounts exist)

1. **Apple.** Create the App ID `au.investorproject.app` with Push
   Notifications and Associated Domains, an APNs key, and the App Store
   Connect app. Signing: fastlane `match`, or a distribution certificate and
   profile in GitHub secrets. Add a TestFlight job to `app.yml` using an App
   Store Connect API key.
2. **Google.** Create the Play Console app with Play App Signing, and keep
   the upload keystore in GitHub secrets. Add a job that builds a signed AAB
   (`./gradlew bundleRelease`) and uploads it to internal testing.
3. **Testing.** Test on TestFlight and Play internal testing with James, Rob
   and Anne. Use the checklist in `docs/apps.md`.
4. **Listings, privacy and review notes** are covered in `docs/apps.md`.
5. **Versions.** Bump `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` in the
   Xcode project and `versionName` / `versionCode` in
   `android/app/build.gradle`. If the version in `appendUserAgent` (in
   `capacitor.config.json`) changes, keep the `InvestorProjectApp/` prefix.
