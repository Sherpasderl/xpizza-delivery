# customer-app-native: the Capacitor project of the Sherpa customer app

PLAN-capp-native-shell §1 (APPROVED) · BUILD-ORDER-capp-native-shell N4.

**One source.** The app is the SAME `customer-app/` code. `www/` is GENERATED from a named commit:

    npm run package -- <sha>     # node ../platform/native/package-capp.js --out www --sha <sha>
    npm run verify  -- <sha>     # any drift between www/ and that commit ⇒ exit 1

Nothing in `www/` is ever edited by hand or committed. The driver app's hand-copied `www/` shipped stale builds; this project
exists so that can't happen.

## OWNER-CONFIRMED

- **Bundle id / package name `hn.sherpa.app`** (owner 2026-11-24, DECISIONS). It can't change after the first store upload.
- **The icon and splash:** MOCKUP-capp-native-icon-splash, option A «Celeste» (owner 2026-11-01).
- **The iOS location sentence** (O-8, owner 2026-12-09, DECISIONS): «Usamos tu ubicación para marcar dónde entregamos tu pedido.»,
  from ONE source, `native-assets/ios/usage-strings.json`.

## OWNER-PENDING (nothing here is final until the owner confirms)

- **Display name «Sherpa».**
- **Signing, store records + `store_urls`, listings** (BUILD-ORDER-capp-launch O-3 / O-4);
  `google-services.json` / `GoogleService-Info.plist` (the Firebase app registrations, O-4).

## The native projects (BUILD-ORDER-capp-launch C-4)

- `android/` was created by `npx cap add android` (Capacitor 8.4.0; byte-identical under 8.6.3, whose Android template is unchanged) and is committed; its build output is ignored. JAVA_HOME =
  Android Studio's bundled JBR, set per shell (no system install).
- `ios/` was created by `npx cap add ios` (Capacitor 8.6.3, its Swift Package Manager template; no CocoaPods) + apply-native-assets.js,
  and is committed; its build output and the copied web app are ignored. A guard (native-project C4I-COMMITTED) re-runs the pinned
  CLI's real `cap add ios` + apply in a scratch copy: the committed project must equal it file for file. To regenerate, run the CLI
  with `NODE_OPTIONS=--preserve-symlinks` when node_modules is a symlink (Package.swift then keeps its `../../../node_modules` paths).
  apply-native-assets.js adds everything to the Xcode project itself (no Xcode step): `ThemedBridgeViewController.swift` (Sources),
  `PrivacyInfo.xcprivacy` (Resources; the Apple privacy manifest for Preferences, UserDefaults CA92.1, an N6 gate in the RELEASE
  archive), `App.entitlements` (aps-environment), Firebase Messaging (firebase-ios-sdk EXACT 13.2.0), push in the background modes.
- iOS lifecycle: UIScene (iOS 27 refuses to launch an app without it). Capacitor 8.6.3's template carries the scene manifest and
  `SceneDelegate.swift` (URL opens / user activities → plugins via SceneDelegateProxy); apply-native-assets.js makes its bridge
  `ThemedBridgeViewController`, and our AppDelegate hands every scene session to it. Push registration stays on the AppDelegate.
- iOS push tap with the app killed (Codex #790): the app's `NotificationGate` (AppDelegate.swift) is the notification-center delegate
  from launch (`ios.handleApplicationNotifications: false` in capacitor.config.json, so Capacitor never takes it), also takes the
  scene's launch `notificationResponse`, and delivers each tapped delivery (id + action + delivery date) ONCE to a live bridge router,
  holding it until one attaches; before the bridge, a foreground push shows with the system defaults.
- iOS push: Firebase starts only when `GoogleService-Info.plist` (O-4, never committed) is in `ios/App/App/`; a build step copies it
  into the app. A Debug build without it runs (push registration then fails closed); a Release build without it FAILS.
- Plugins (exact pins): Preferences, StatusBar, Browser (the shell's ONE `openDocument` = the in-app browser sheet) and
  PushNotifications (the version `customer-app/capp-push.js`'s fake is pinned to).

## Dark mode / launch frames at `cap add` (PLAN-capp-dark-mode §4, APPROVED)

Every frame before the JS runs is a native resource. Right after `npx cap add android` / `ios` (and `npx cap sync`, which installs
`@capacitor/status-bar`), from the repo root:

    CHROME=/path/to/chrome node platform/native/render-brand-assets.mjs   # the brand PNGs (Chrome slot) — apply refuses without them
    node platform/native/apply-native-assets.js

It writes (sources in `native-assets/`; patches anchored on Capacitor's own template text — ONE vendored version (8.6.3), hashed in
`platform/native/vendor/capacitor-templates/` — a drifted template is refused):

- Android: `colors.xml` / `bools.xml` (values + values-night: `page_bg` = capp.css `--page-bg`, `splash_bg` = Celeste / Noche, the
  bars' icon contrast); `styles.xml` (the DayNight activity theme's window = `page_bg`; the Android 12+ splash background + mark);
  the splash marks (`drawable-xxxhdpi` / `drawable-night-xxxhdpi`); `MainActivity.java` (the WebView painted with `page_bg` in
  onCreate / onConfigurationChanged / onResume). The launcher icon: the adaptive icon (Celeste background, the mark foreground, the
  themed monochrome layer) + the legacy icon at xxxhdpi; the template's lower densities are removed.
- iOS: the `PageBackground` / `SplashBackground` colour assets (Any / Dark); `ThemedBridgeViewController.swift` (in the App
  target) set as Main.storyboard's bridge controller; the launch screen = the 104 pt mark (1x/2x/3x, light + dark) centred
  over `SplashBackground`. All-or-nothing: every destination is checked (template or already-applied bytes, inside the project, no
  symlinks) before anything is written.

The status bar's icon style follows the theme from the shell (CappTheme.barStyle → StatusBar.setStyle); its background is never set.
