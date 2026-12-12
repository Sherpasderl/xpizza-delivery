'use strict';
// PLAN-capp-native-shell §1.2 (BUILD-ORDER N4 partial) — the Capacitor project is configured for ONE source and carries the
// Apple privacy manifest Preferences needs. Static only (no `cap add`, no Xcode). Run: node platform/native/native-project.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const ROOT = path.join(__dirname, '..', '..'), P = path.join(ROOT, 'customer-app-native');
const cfg = JSON.parse(fs.readFileSync(path.join(P, 'capacitor.config.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(P, 'package.json'), 'utf8'));
const readme = fs.readFileSync(path.join(P, 'README.md'), 'utf8');

assert.deepStrictEqual(Object.keys(cfg).sort(), ['appId', 'appName', 'ios', 'webDir']);
// Codex #790 P1 (cold-start push tap): Capacitor never takes the notification-center delegate — the app's NotificationGate owns it from launch
assert.deepStrictEqual(cfg.ios, { handleApplicationNotifications: false }, '🔴 C4I-COLD: capacitor.config ios.handleApplicationNotifications is false (the gate is the delegate)');
assert.strictEqual(cfg.webDir, 'www'); assert.match(cfg.appId, /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/);
assert.ok(/## OWNER-CONFIRMED\n\n- \*\*Bundle id \/ package name `([^`]+)`\*\* \(owner 2026-11-24/.test(readme) && readme.includes(`\`${cfg.appId}\`** (owner 2026-11-24`), '🔴 the bundle id is the OWNER-CONFIRMED one (2026-11-24) — the README names exactly the config\'s appId');
assert.ok(!(cfg.server && 'appStartPath' in cfg.server), 'the start path is Capacitor\'s default /index.html — the packaged shell (appStartPath would APPEND a path)');
assert.strictEqual(require('./package-capp').ENTRY, 'index.html', 'the packager writes the entry Capacitor starts at');
ok(`capacitor.config: webDir www, appId ${cfg.appId} (owner-confirmed 2026-11-24, in the README), no extra keys but ios.handleApplicationNotifications false (C4I-COLD); the start = the default /index.html = the packaged shell`);

const ign = fs.readFileSync(path.join(P, '.gitignore'), 'utf8').split('\n');
assert.ok(ign.includes('www/'), '🔴 www/ must never be committed (it is generated)');
assert.match(pkg.scripts.package, /^node \.\.\/platform\/native\/package-capp\.js --target native --env production --out www --sha$/); assert.match(pkg.scripts.verify, /--target native --env production .*--verify/);
const sites = JSON.parse(fs.readFileSync(path.join(ROOT, 'platform', 'sites.json'), 'utf8'));
assert.ok(!sites.deployments.some((d) => d.folder === 'customer-app-native'), 'not a Netlify site folder');
ok('www/ is gitignored and only ever written by the packager (npm run package / verify); the project is not a deployed site');

const deps = pkg.dependencies, CORE = ['@capacitor/core', '@capacitor/cli', '@capacitor/ios', '@capacitor/android'];
for (const [k, v] of Object.entries(deps)) assert.match(v, /^\d+\.\d+\.\d+$/, `${k} is pinned EXACTLY (no range)`);
assert.ok(CORE.every((k) => deps[k] === deps['@capacitor/core']), 'core / cli / ios / android on one version');
assert.ok(deps['@capacitor/preferences'] && deps['@capacitor/preferences'].split('.')[0] === deps['@capacitor/core'].split('.')[0], 'Preferences on the same major');
ok(`Capacitor ${deps['@capacitor/core']} (core/cli/ios/android, exact) + Preferences ${deps['@capacitor/preferences']}`);

const pi = fs.readFileSync(path.join(P, 'native-assets', 'ios', 'PrivacyInfo.xcprivacy'), 'utf8');
assert.match(pi, /<key>NSPrivacyAccessedAPIType<\/key>\s*<string>NSPrivacyAccessedAPICategoryUserDefaults<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>\s*<string>CA92\.1<\/string>\s*<\/array>/);
assert.match(pi, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
ok('the Apple privacy manifest declares UserDefaults with reason CA92.1 (Preferences), no tracking');
// ── PLAN-capp-dark-mode §4: the native resources for every pre-JS frame (applied at `cap add` by apply-native-assets.js) ──
const crypto = require('crypto'), os = require('os');
const A = require('./apply-native-assets.js');
const VT = path.join(__dirname, 'vendor', 'capacitor-templates'), TL = JSON.parse(fs.readFileSync(path.join(__dirname, 'vendor', 'capacitor-templates.lock.json'), 'utf8'));
assert.strictEqual(TL.version, deps['@capacitor/cli'], '🔴 the vendored templates are the pinned Capacitor CLI\'s');
for (const [f, m] of Object.entries(TL.files)) assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(path.join(VT, TL.version, f))).digest('hex'), m.sha256, `🔴 ${f} drifted from the lock (vendored, never edited)`);
const T = (f) => fs.readFileSync(path.join(VT, TL.version, f), 'utf8');
ok(`the Capacitor ${TL.version} template files the apply step patches are vendored byte-for-byte (sha256 lock, ${Object.keys(TL.files).length} files)`);

const NA = path.join(P, 'native-assets'), CSS = fs.readFileSync(path.join(ROOT, 'customer-app', 'capp.css'), 'utf8');
const pageBg = { light: (CSS.match(/:root\{--page-bg:(#[0-9A-F]{6})\}/) || [])[1], dark: (CSS.match(/:root\[data-theme="dark"\]\{--page-bg:(#[0-9A-F]{6})\}/) || [])[1] };
assert.ok(pageBg.light && pageBg.dark, 'premise: capp.css --page-bg, light + dark');
const BA = require('./brand-assets.js');
const colorOf = (d, name) => (fs.readFileSync(path.join(NA, 'android', 'res', d, 'colors.xml'), 'utf8').match(new RegExp(`<color name="${name}">(#[0-9A-F]{6})</color>`)) || [])[1];
assert.deepStrictEqual([colorOf('values', 'page_bg'), colorOf('values-night', 'page_bg')], [pageBg.light, pageBg.dark], '🔴 Android page_bg = capp.css --page-bg (values / values-night)');
assert.deepStrictEqual([colorOf('values', 'splash_bg'), colorOf('values-night', 'splash_bg')], [BA.COLORS.splash_background, BA.COLORS.splash_background_night], '🔴 Android splash = Celeste / Noche (the approved table, brand-assets)');
const boolOf = (d) => (fs.readFileSync(path.join(NA, 'android', 'res', d, 'bools.xml'), 'utf8').match(/<bool name="light_bars">(true|false)<\/bool>/) || [])[1];
assert.deepStrictEqual([boolOf('values'), boolOf('values-night')], ['true', 'false'], '🔴 the bars\' icons: dark on light, light on dark (values-night)');
ok('Android colours: page_bg = capp.css --page-bg and splash_bg = Celeste / Noche, each with its values-night pair; light_bars true / false');

// C-4 (the first Gradle build, 12-02): aapt2 refuses «--» inside an XML comment (XML 1.0 §2.5), and no static read caught it.
const xmlFiles = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? xmlFiles(path.join(d, e.name)) : /\.(xml|xcprivacy|svg|storyboard|plist)$/.test(e.name) ? [path.join(d, e.name)] : []);
const shipped = xmlFiles(NA);
assert.ok(shipped.filter((f) => f.endsWith('colors.xml')).length === 2 && shipped.some((f) => f.endsWith('.svg')), 'premise: the scan reaches the colour resources and the brand art');
const badComments = shipped.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/<!--([\s\S]*?)-->/g)].filter((m) => m[1].includes('--') || m[1].endsWith('-')).map(() => path.relative(NA, f)));
assert.deepStrictEqual(badComments, [], '🔴 no shipped XML comment contains «--» (aapt2: "The string \\"--\\" is not permitted within comments")');
ok(`every shipped XML resource (${shipped.length} files) is comment-legal: no «--» inside a comment`);

const st = A.patchStyles(T('android/styles.xml'));
const styleOf = (name) => (st.match(new RegExp(`<style name="${name.replace(/\./g, '\\.')}" parent="([^"]+)">([\\s\\S]*?)</style>`)) || []);
const [, appParent, appBody] = styleOf('AppTheme.NoActionBar'), [, launchParent, launchBody] = styleOf('AppTheme.NoActionBarLaunch');
assert.strictEqual(appParent, 'Theme.AppCompat.DayNight.NoActionBar', '🔴 the activity theme stays DayNight (the WebView reads prefers-color-scheme from it)');
for (const it of ['<item name="android:windowBackground">@color/page_bg</item>', '<item name="android:windowLightStatusBar">@bool/light_bars</item>', '<item name="android:windowLightNavigationBar" tools:targetApi="27">@bool/light_bars</item>'])
  assert.ok(appBody.includes(it), `🔴 AppTheme.NoActionBar: ${it}`);
assert.strictEqual(launchParent, 'Theme.SplashScreen');
for (const it of ['<item name="windowSplashScreenBackground">@color/splash_bg</item>', '<item name="windowSplashScreenAnimatedIcon">@drawable/splash_icon</item>', '<item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>'])
  assert.ok(launchBody.includes(it), `🔴 the Android 12+ launch theme: ${it}`);
assert.ok(!/forceDark|ForceDark/.test(st), 'no algorithmic darkening (we declare color-scheme)');
assert.throws(() => A.patchStyles(st), /anchor occurs 0×/, 'the patch applies to the TEMPLATE bytes only (re-running is apply()\'s job: it recognises its own applied bytes)');
assert.throws(() => A.patchStyles(T('android/styles.xml').replace('<item name="android:background">@null</item>', '')), /anchor occurs 0×/, '🔴 a drifted template is REFUSED, never patched by guess');
assert.ok(/android:configChanges="[^"]*\buiMode\b/.test(T('android/AndroidManifest.xml')), '🔴 the template keeps uiMode in configChanges (a theme switch reaches onConfigurationChanged)');
ok(`styles.xml (the real ${TL.version} template, patched): DayNight kept, window = page_bg, the bars from values-night, the 12+ splash Celeste / Noche + the mark; a drifted template refused; the manifest keeps uiMode`);

const ma = A.mainActivity(cfg.appId);
assert.ok(ma.startsWith(`package ${cfg.appId};`) && /class MainActivity extends BridgeActivity/.test(ma));
const bodyOf = (m) => (ma.match(new RegExp(`public void ${m}\\([^)]*\\) \\{([\\s\\S]*?)\\n    \\}`)) || [])[1] || '';
for (const m of ['onCreate', 'onConfigurationChanged', 'onResume']) { const b = bodyOf(m); assert.ok(/super\.\w+\(/.test(b) && b.indexOf('paintWebView();') > b.indexOf('super.'), `🔴 MainActivity.${m}: super first, then the WebView painted`); }
assert.ok(/getBridge\(\)\.getWebView\(\)\.setBackgroundColor\(ContextCompat\.getColor\(this, R\.color\.page_bg\)\)/.test(ma), '🔴 the WebView gets the THEME\'s page colour (R.color.page_bg, through values-night)');
assert.throws(() => A.mainActivity('Bad Id'), /appId/);
ok('MainActivity (the bundle id\'s package): the WebView painted with R.color.page_bg in onCreate, onConfigurationChanged and onResume — after super');

// Codex #596 P2-1: with no google-services.json the Gradle plugin is skipped (app/build.gradle), so no Firebase app exists — and the
// pinned PushNotifications plugin's register() calls FirebaseMessaging.getInstance() uncaught (a native crash). Gate it NATIVELY:
// no `google_app_id` resource (what google-services generates and FirebaseOptions.fromResource reads) ⇒ the plugin is never put on
// the bridge ⇒ window.Capacitor.Plugins.PushNotifications is absent (JSExport writes only bridged plugins) ⇒ capp-push «unavailable»
const PUSH_SRC = fs.readFileSync(path.join(P, 'node_modules', '@capacitor', 'push-notifications', 'android', 'src', 'main', 'java', 'com', 'capacitorjs', 'plugins', 'pushnotifications', 'PushNotificationsPlugin.java'), 'utf8');
const PUSH_NAME = (PUSH_SRC.match(/@CapacitorPlugin\(\s*name = "([^"]+)"/) || [])[1];
assert.strictEqual(PUSH_NAME, 'PushNotifications', 'premise: the pinned plugin\'s bridge name');
assert.ok(/apply plugin: 'com\.google\.gms\.google-services'/.test(fs.readFileSync(path.join(P, 'android', 'app', 'build.gradle'), 'utf8')) && /google-services\.json/.test(fs.readFileSync(path.join(P, 'android', 'app', 'build.gradle'), 'utf8')), 'premise: the Gradle google-services step runs only with google-services.json');
const loadBody = (ma.match(/protected void load\(\) \{([\s\S]*?)\n    \}/) || [])[1] || '';
assert.ok(/getResources\(\)\.getIdentifier\("google_app_id", "string", getPackageName\(\)\) != 0/.test(ma), '🔴 PUSH-GATE: Firebase readiness = the google_app_id resource exists');
assert.ok(loadBody.includes('firebaseReady()') && loadBody.includes('bridgeBuilder.setPlugins(') && loadBody.split('super.load()').length - 1 === 1 && loadBody.indexOf('super.load()') > loadBody.indexOf('bridgeBuilder.setPlugins(') && /super\.load\(\);\s*$/.test(loadBody), '🔴 PUSH-GATE: MainActivity.load() swaps the plugin list BEFORE the bridge is created (super.load() last)');
assert.ok(ma.includes(`"${PUSH_NAME}".equals(`) && /new PluginManager\(getAssets\(\)\)\.loadPluginClasses\(\)/.test(ma) && /keep\.add\(AppSettingsPlugin\.class\)/.test(ma), '🔴 PUSH-GATE: every loaded plugin kept EXCEPT PushNotifications; AppSettings kept');
// the token is minted ONLY by register() (the pinned source): with the plugin off the bridge nothing can mint one
const regBody = (PUSH_SRC.match(/public void register\(PluginCall call\) \{([\s\S]*?)\n    \}/) || [])[1] || '';
assert.ok(/setAutoInitEnabled\(true\)/.test(regBody) && /getToken\(\)/.test(regBody) && PUSH_SRC.split('getToken()').length - 1 === 1 && PUSH_SRC.split('setAutoInitEnabled(true)').length - 1 === 1, 'premise: only register() turns auto-init on and asks for a token');
ok(`PUSH-GATE (Codex #596 P2-1): no google_app_id ⇒ MainActivity keeps «${PUSH_NAME}» off the bridge (no Firebase call can run); only register() ever mints a token`);

// «Abrir Ajustes» (MOCKUP-capp-push r1 F2c; Codex r1 P2-9, advisor ruling (a)): the first-party AppSettings plugin on both platforms.
// Each platform is its own cell (a failure is recorded, the other still runs; both reported at the end) — so each RED is its own
const settingsReds = [];
const settingsCell = (name, fn) => { try { fn(); ok(name); } catch (e) { const m = `${name}: ${e.message.split('\n')[0]}`; settingsReds.push(m); console.log(`  ✗ ${m}`); } };
settingsCell('AppSettings (Android): ACTION_APPLICATION_DETAILS_SETTINGS for the runtime package; registered in MainActivity.onCreate before super', () => {
assert.equal(typeof A.appSettingsPlugin, 'function', '🔴 SETTINGS-ANDROID: the apply step carries the plugin');
const asp = A.appSettingsPlugin(cfg.appId);
assert.ok(asp.startsWith(`package ${cfg.appId};`) && /@CapacitorPlugin\(name = "AppSettings"\)/.test(asp) && /public class AppSettingsPlugin extends Plugin/.test(asp), '🔴 SETTINGS-ANDROID: the plugin, named AppSettings, in the activity\'s package');
assert.ok(/new Intent\(Settings\.ACTION_APPLICATION_DETAILS_SETTINGS, Uri\.fromParts\("package", getContext\(\)\.getPackageName\(\), null\)\)/.test(asp), '🔴 SETTINGS-ANDROID: THIS app\'s settings page, its package read at runtime');
assert.equal(asp.split(cfg.appId).length - 1, 1, 'the id appears ONCE — the package line; never hard-coded in the intent');
assert.ok(/@PluginMethod\s+public void open\(PluginCall call\)/.test(asp) && /call\.reject\("settings_unavailable"\)/.test(asp), 'open() resolves, or rejects — never hangs');
const oc = bodyOf('onCreate');
assert.ok(oc.indexOf('registerPlugin(AppSettingsPlugin.class);') >= 0 && oc.indexOf('registerPlugin(AppSettingsPlugin.class);') < oc.indexOf('super.onCreate('), '🔴 SETTINGS-ANDROID: MainActivity registers it BEFORE super.onCreate (the bridge starts there)');
});

const csOf = (c) => JSON.parse(fs.readFileSync(path.join(NA, 'ios', 'App', 'Assets.xcassets', `${c}.colorset`, 'Contents.json'), 'utf8')).colors;
const hex = (e) => '#' + ['red', 'green', 'blue'].map((k) => e.color.components[k].slice(2)).join('').toUpperCase();
for (const [c, want] of [['PageBackground', pageBg], ['SplashBackground', { light: BA.COLORS.splash_background, dark: BA.COLORS.splash_background_night }]]) {
  const cs = csOf(c), any = cs.find((e) => !e.appearances), dark = cs.find((e) => e.appearances && e.appearances.some((a) => a.appearance === 'luminosity' && a.value === 'dark'));
  assert.deepStrictEqual([cs.length, hex(any), hex(dark)], [2, want.light, want.dark], `🔴 iOS ${c}: Any / Dark`);
}
const sw = fs.readFileSync(path.join(NA, 'ios', 'App', 'ThemedBridgeViewController.swift'), 'utf8');
assert.ok(/class ThemedBridgeViewController: CAPBridgeViewController/.test(sw) && /UIColor\(named: "PageBackground"\)/.test(sw) && /webView\?\.backgroundColor = bg/.test(sw) && /view\.backgroundColor = bg/.test(sw), '🔴 the iOS bridge controller paints PageBackground on the view + web view');
settingsCell('AppSettings (iOS): in the already-compiled bridge controller file, registered in capacitorDidLoad, opens openSettingsURLString', () => {
assert.ok(/override open func capacitorDidLoad\(\) \{\s*bridge\?\.registerPluginInstance\(AppSettingsPlugin\(\)\)/.test(sw), '🔴 SETTINGS-IOS: the bridge controller registers the plugin as the bridge loads');
assert.ok(/@objc\(AppSettingsPlugin\)\s*public class AppSettingsPlugin: CAPPlugin, CAPBridgedPlugin/.test(sw) && /jsName = "AppSettings"/.test(sw) && /CAPPluginMethod\(name: "open", returnType: CAPPluginReturnPromise\)/.test(sw), '🔴 SETTINGS-IOS: the plugin AppSettings.open()');
assert.ok(/URL\(string: UIApplication\.openSettingsURLString\)/.test(sw) && /UIApplication\.shared\.open\(url/.test(sw), '🔴 SETTINGS-IOS: THIS app\'s Settings page (openSettingsURLString)');
});
const sb = A.patchStoryboard(T('ios/Main.storyboard'));
assert.ok(sb.includes('customClass="ThemedBridgeViewController" customModule="App" customModuleProvider="target"') && !sb.includes('customClass="CAPBridgeViewController"'), '🔴 Main.storyboard uses the themed controller');
const sc = A.splashContents();
assert.deepEqual(sc.images.filter((i) => !i.appearances).map((i) => [i.filename, i.scale]), [['splash-mark-light-104.png', '1x'], ['splash-mark-light-208.png', '2x'], ['splash-mark-light-312.png', '3x']], '🔴 the launch image = the approved 104 pt mark (1x/2x/3x), light');
assert.deepEqual(sc.images.filter((i) => i.appearances).map((i) => i.filename), ['splash-mark-dark-104.png', 'splash-mark-dark-208.png', 'splash-mark-dark-312.png'], '🔴 … and its dark appearance');
for (const f of [...A.MARKS.light, ...A.MARKS.dark]) assert.deepEqual(BA.files().find(([k]) => k === f.replace(/\.png$/, '.svg'))[2], { w: +f.match(/-(\d+)\.png$/)[1], h: +f.match(/-(\d+)\.png$/)[1], alpha: true }, `${f}: the generator's own size, transparent (the colour shows through)`);
const ls = A.patchLaunchScreen(T('ios/LaunchScreen.storyboard'));
const iv = (ls.match(/<imageView key="view"[^>]*>/) || [''])[0];
assert.ok(/contentMode="center"/.test(iv) && /image="Splash"/.test(iv), '🔴 Codex dark r1 #1: the mark is CENTRED at its own size (never scaleAspectFill — the 2732 square drew a ~225 pt mark at 390×844)');
assert.ok(ls.includes('<color key="backgroundColor" name="SplashBackground"/>') && ls.includes('<image name="Splash" width="104" height="104"/>'), '🔴 over the SplashBackground colour asset; the mark is 104 pt');
const [r, g, b] = (ls.match(/<namedColor name="SplashBackground">\s*<color red="([\d.]+)" green="([\d.]+)" blue="([\d.]+)"/) || []).slice(1).map(Number);
assert.deepEqual([r, g, b].map((v) => Math.round(v * 255)), [0x8E, 0xC0, 0xFF], 'the storyboard\'s design-time colour = Celeste');
ok('iOS: PageBackground (= --page-bg) and SplashBackground (Celeste / Noche) Any/Dark; the themed bridge controller; the launch screen = the 104 pt mark centred over SplashBackground, light + dark');

// apply() — onto a scratch project laid out EXACTLY as `cap add` generates it (the vendored template files at their real paths)
// C-4 iOS (rule 29): what `cap add ios` writes into Info.plist / project.pbxproj AFTER copying the template — the app name and the bundle id —
// produced by the pinned CLI's OWN editProjectSettingsIOS (ios/common.js), run in a child process on a copy of the vendored template
const CAP_IOS = (() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'capp-capios-')), proj = path.join(d, 'App.xcodeproj'), app = path.join(d, 'App');
  try {
    fs.mkdirSync(proj); fs.mkdirSync(app);
    fs.writeFileSync(path.join(proj, 'project.pbxproj'), T('ios/project.pbxproj')); fs.writeFileSync(path.join(app, 'Info.plist'), T('ios/Info.plist'));
    const cli = path.join(P, 'node_modules', '@capacitor', 'cli', 'dist', 'ios', 'common.js');
    require('child_process').execFileSync(process.execPath, ['-e', `require(${JSON.stringify(cli)}).editProjectSettingsIOS({ app: { appId: ${JSON.stringify(cfg.appId)}, appName: ${JSON.stringify(cfg.appName)} }, ios: { nativeXcodeProjDirAbs: ${JSON.stringify(proj)}, nativeTargetDirAbs: ${JSON.stringify(app)} } }).catch((e) => { console.error(e); process.exit(1); })`]);
    return { plist: fs.readFileSync(path.join(app, 'Info.plist'), 'utf8'), pbx: fs.readFileSync(path.join(proj, 'project.pbxproj'), 'utf8') };
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
})();
assert.ok(CAP_IOS.plist.includes(`<string>${cfg.appName}</string>`) && CAP_IOS.pbx.includes(`PRODUCT_BUNDLE_IDENTIFIER = ${cfg.appId};`), 'premise: the real CLI rewrote the name and the bundle id');
{
  // (R) the planner's replica of `cap add ios`'s rewrite == the REAL CLI's (the drift check accepts exactly what the generator writes)
  assert.strictEqual(typeof A.capAddIOS, 'function', '🔴 C4I-CAP: apply-native-assets exposes its `cap add ios` rewrite');
  const r = A.capAddIOS({ plist: T('ios/Info.plist'), pbx: T('ios/project.pbxproj') }, cfg.appId, cfg.appName);
  assert.strictEqual(r.plist, CAP_IOS.plist, '🔴 C4I-CAP: Info.plist = the real CLI\'s'); assert.strictEqual(r.pbx, CAP_IOS.pbx, '🔴 C4I-CAP: project.pbxproj = the real CLI\'s');
}
ok('C4I-CAP: the accepted iOS template = the template as the pinned CLI\'s own editProjectSettingsIOS rewrites it (name, bundle id)');
const MAIN_REL = `android/app/src/main/java/${cfg.appId.split('.').join('/')}/MainActivity.java`;
const EXAMPLE_REL = 'android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java';
const ICON_DENSITIES = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capp-native-'));
  const put = (rel, src) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, src); };
  put('android/app/src/main/res/values/styles.xml', T('android/styles.xml')); put('android/app/src/main/AndroidManifest.xml', T('android/AndroidManifest.xml'));
  put(MAIN_REL, A.generatedMainActivity(cfg.appId));
  put(EXAMPLE_REL, T('android/ExampleInstrumentedTest.java'));   // Codex #596 P3: the template's instrumented test
  put('ios/App/App/Base.lproj/Main.storyboard', T('ios/Main.storyboard')); put('ios/App/App/Base.lproj/LaunchScreen.storyboard', T('ios/LaunchScreen.storyboard'));
  put('ios/App/App/Assets.xcassets/Splash.imageset/Contents.json', T('ios/Splash.imageset.Contents.json'));
  for (const f of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) put(`ios/App/App/Assets.xcassets/Splash.imageset/${f}`, 'png');
  // C-4 launcher icons: the template's adaptive XML + background colour, its icon PNGs at every density, iOS's one AppIcon
  put('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml', T('android/ic_launcher.xml')); put('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml', T('android/ic_launcher_round.xml'));
  put('android/app/src/main/res/values/ic_launcher_background.xml', T('android/ic_launcher_background.xml'));
  for (const d of ICON_DENSITIES) for (const f of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) put(`android/app/src/main/res/mipmap-${d}/${f}`, 'template png');
  for (const o of ['port', 'land']) for (const d of ICON_DENSITIES) put(`android/app/src/main/res/drawable-${o}-${d}/splash.png`, 'template png');
  put('android/app/src/main/res/drawable/splash.png', 'template png'); put('android/app/src/main/res/drawable/ic_launcher_background.xml', '<vector/>'); put('android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml', '<vector/>');
  put('ios/App/App/Assets.xcassets/AppIcon.appiconset/Contents.json', T('ios/AppIcon.appiconset.Contents.json')); put('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png', 'template png');
  // C-4 iOS: AppDelegate / Info.plist / project.pbxproj exactly as `cap add ios` leaves them (the REAL CLI's rewrite — CAP_IOS below)
  put('ios/App/App/AppDelegate.swift', T('ios/AppDelegate.swift')); put('ios/App/App/SceneDelegate.swift', T('ios/SceneDelegate.swift')); put('ios/App/App/Info.plist', CAP_IOS.plist); put('ios/App/App.xcodeproj/project.pbxproj', CAP_IOS.pbx);
  return dir;
}
const tree = (dir) => { const out = {}; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isSymbolicLink()) out[path.relative(dir, p)] = 'link'; else if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } }; walk(dir); return out; };
const RUN = { appId: cfg.appId, appName: cfg.appName, android: true, ios: true, png: false };
// ALL-OR-NOTHING (Codex dark r1 #3): a drifted / customized / missing file refuses BEFORE any write — the whole tree unchanged
for (const [label, spoil, re] of [
  ['the activity theme re-parented DayNight → Light', (d) => { const p = path.join(d, 'android/app/src/main/res/values/styles.xml'); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('Theme.AppCompat.DayNight.NoActionBar', 'Theme.AppCompat.Light.NoActionBar')); }, /styles\.xml: neither/],
  ['styles.xml missing', (d) => fs.rmSync(path.join(d, 'android/app/src/main/res/values/styles.xml')), /styles\.xml absent/],
  ['a customized MainActivity', (d) => fs.appendFileSync(path.join(d, MAIN_REL), '// a hand edit\n'), /MainActivity\.java: neither/],
  ['a customized LaunchScreen', (d) => { const p = path.join(d, 'ios/App/App/Base.lproj/LaunchScreen.storyboard'); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('scaleAspectFill', 'scaleAspectFit')); }, /LaunchScreen\.storyboard: neither/],
]) {
  const dir = scratch();
  try { spoil(dir); const before = tree(dir); assert.throws(() => A.apply(dir, RUN), re, `🔴 ${label}: refused`); assert.deepStrictEqual(tree(dir), before, `🔴 ${label}: NOTHING written (preflight before any write)`); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
{
  const dir = scratch();
  try {
    const done = A.apply(dir, RUN);
    assert.ok(done.includes(MAIN_REL.replace('MainActivity.java', 'AppSettingsPlugin.java')), '🔴 SETTINGS-ANDROID: apply() writes the plugin next to MainActivity');
    assert.ok(done.includes(MAIN_REL) && done.includes('ios/App/App/ThemedBridgeViewController.swift') && done.includes('- ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732.png'), 'the applied set (incl. the template splash PNGs removed)');
    const t1 = tree(dir);
    assert.strictEqual(t1['android/app/src/main/res/values/styles.xml'], st, 'the applied styles = the patch of the real template');
    assert.strictEqual(t1[MAIN_REL], A.mainActivity(cfg.appId)); assert.strictEqual(t1['ios/App/App/Base.lproj/LaunchScreen.storyboard'], ls);
    A.apply(dir, RUN); assert.deepStrictEqual(tree(dir), t1, 'idempotent: a second run leaves every byte as it was');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// a destination that resolves OUTSIDE the project through a symlink (Codex dark r1 #4): refused, the outside untouched, nothing written
{
  const dir = scratch(), out = fs.mkdtempSync(path.join(os.tmpdir(), 'capp-outside-'));
  try {
    const vals = path.join(dir, 'android/app/src/main/res/values');
    fs.writeFileSync(path.join(out, 'styles.xml'), T('android/styles.xml')); fs.rmSync(vals, { recursive: true }); fs.symlinkSync(out, vals);
    const before = tree(dir), outside = tree(out);
    assert.throws(() => A.apply(dir, RUN), /values is a symlink|resolves outside the native project/, '🔴 a symlinked directory escaping the project is refused');
    assert.deepStrictEqual(tree(out), outside, '🔴 the outside directory untouched'); assert.deepStrictEqual(tree(dir), before, '🔴 nothing written inside either');
    const f = path.join(dir, MAIN_REL); fs.rmSync(vals); fs.mkdirSync(vals); fs.writeFileSync(path.join(vals, 'styles.xml'), T('android/styles.xml'));
    fs.writeFileSync(path.join(out, 'Main.java'), A.generatedMainActivity(cfg.appId)); fs.rmSync(f); fs.symlinkSync(path.join(out, 'Main.java'), f);
    assert.throws(() => A.apply(dir, RUN), /symlink|outside/, '🔴 a symlinked destination file is refused');
    // Codex dark r2 #4: a DANGLING link (its target absent) — exists() is false for it; the write would CREATE the outside file
    fs.rmSync(f); fs.writeFileSync(f, A.generatedMainActivity(cfg.appId));
    const dangling = path.join(out, 'new-colors.xml'), cx = path.join(vals, 'colors.xml');
    fs.symlinkSync(dangling, cx);
    const before2 = tree(dir);
    assert.throws(() => A.apply(dir, RUN), /colors\.xml is a symlink/, '🔴 a dangling symlinked destination is refused');
    assert.ok(!fs.existsSync(dangling), '🔴 its outside target is NOT created'); assert.deepStrictEqual(tree(dir), before2, '🔴 nothing written');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); }
}
// ── C-4: the launcher icons (MOCKUP-capp-native-icon-splash, option A «Celeste», owner 11-01) + the iOS privacy manifest, applied at `cap add` ──
{
  const dir = scratch(), RES = 'android/app/src/main/res', AI = 'ios/App/App/Assets.xcassets/AppIcon.appiconset', brand = (f) => fs.readFileSync(path.join(NA, 'brand', f));
  try {
    A.apply(dir, { ...RUN, png: true });
    const t = tree(dir), raw = (rel) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel)) : Buffer.alloc(0));   // absent ⇒ empty: the cell's own assertion reports it
    for (const x of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
      const xml = t[`${RES}/mipmap-anydpi-v26/${x}`];
      assert.strictEqual(xml.split('<monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>').length - 1, 1, `🔴 ICON-ANDROID: ${x} declares the themed (monochrome) layer once`);
      assert.ok(xml.includes('<background android:drawable="@color/ic_launcher_background"/>') && xml.includes('<foreground android:drawable="@mipmap/ic_launcher_foreground"/>'), `${x}: the template's two layers kept`);
    }
    assert.strictEqual((t[`${RES}/values/ic_launcher_background.xml`].match(/<color name="ic_launcher_background">(#[0-9A-F]{6})<\/color>/) || [])[1], BA.COLORS.icon_background, '🔴 ICON-ANDROID: the icon background = Celeste (brand-assets COLORS.icon_background), never the template white');
    for (const d of ICON_DENSITIES.filter((x) => x !== 'xxxhdpi')) for (const f of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) assert.ok(!(`${RES}/mipmap-${d}/${f}` in t), `🔴 ICON-ANDROID: the template's ${d}/${f} is removed (no density keeps Capacitor's icon)`);
    for (const [f, b] of [['ic_launcher.png', 'android-legacy-192.png'], ['ic_launcher_round.png', 'android-legacy-192.png'], ['ic_launcher_foreground.png', 'android-foreground-432.png'], ['ic_launcher_monochrome.png', 'android-monochrome-432.png']]) assert.ok(raw(`${RES}/mipmap-xxxhdpi/${f}`).equals(brand(b)), `🔴 ICON-ANDROID: xxxhdpi/${f} = ${b}`);
    // the pre-12 launch window (the launch theme's android:background = @drawable/splash): the derived Celeste / Noche splash, never Capacitor's
    assert.ok(raw(`${RES}/drawable/splash.png`).equals(brand('splash-2732.png')), '🔴 SPLASH-ANDROID: drawable/splash.png = the Celeste splash (splash-2732)');
    assert.ok(raw(`${RES}/drawable-night/splash.png`).equals(brand('splash-dark-2732.png')), '🔴 SPLASH-ANDROID: drawable-night/splash.png = the Noche splash (splash-dark-2732)');
    for (const o of ['port', 'land']) for (const d of ICON_DENSITIES) assert.ok(!(`${RES}/drawable-${o}-${d}/splash.png` in t), `🔴 SPLASH-ANDROID: the template's drawable-${o}-${d}/splash.png is removed (it would win over ours)`);
    for (const f of ['drawable/ic_launcher_background.xml', 'drawable-v24/ic_launcher_foreground.xml']) assert.ok(!(`${RES}/${f}` in t), `🔴 ICON-ANDROID: the template's unused ${f} (Capacitor's art) is removed`);
    const ic = JSON.parse(t[`${AI}/Contents.json`]);
    assert.deepStrictEqual(ic.images.map((i) => [i.filename, i.size, i.platform, i.idiom, (i.appearances || []).map((a) => `${a.appearance}:${a.value}`).join()]), [['AppIcon-1024.png', '1024x1024', 'ios', 'universal', ''], ['AppIcon-dark-1024.png', '1024x1024', 'ios', 'universal', 'luminosity:dark'], ['AppIcon-tinted-1024.png', '1024x1024', 'ios', 'universal', 'luminosity:tinted']], '🔴 ICON-IOS: one 1024 icon per appearance (Any, Dark, Tinted)');
    assert.ok(!(`${AI}/AppIcon-512@2x.png` in t), '🔴 ICON-IOS: the template icon is removed');
    for (const [f, b] of [['AppIcon-1024.png', 'ios-icon-1024.png'], ['AppIcon-dark-1024.png', 'ios-icon-dark-1024.png'], ['AppIcon-tinted-1024.png', 'ios-icon-tinted-1024.png']]) assert.ok(raw(`${AI}/${f}`).equals(brand(b)), `🔴 ICON-IOS: ${f} = ${b}`);
    assert.ok(raw('ios/App/App/PrivacyInfo.xcprivacy').equals(fs.readFileSync(path.join(NA, 'ios', 'PrivacyInfo.xcprivacy'))), '🔴 PRIVACY-IOS: the privacy manifest is placed in the App folder at apply time');
    // Codex #596 P2-2: a configured (google-services.json) build with the push flag OFF mints no token — FCM auto-init is off in the
    // manifest (Firebase «prevent auto-initialization»), so only register() (flag on + consent: PUSH-DARK) turns it on; no analytics
    const mf = t['android/app/src/main/AndroidManifest.xml'], appEl = (mf.match(/<application[\s\S]*?<\/application>/) || [''])[0];
    assert.ok(appEl.includes('<meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />'), '🔴 AUTOINIT: FCM auto-init off in <application>');
    assert.ok(appEl.includes('<meta-data android:name="firebase_analytics_collection_deactivated" android:value="true" />'), '🔴 AUTOINIT: analytics collection deactivated');
    assert.strictEqual(mf.split('firebase_messaging_auto_init_enabled').length - 1, 1, 'once');
    // Codex #596 P3: the template's instrumented test asserts THIS app's package
    assert.ok(t[EXAMPLE_REL].includes(`assertEquals("${cfg.appId}", appContext.getPackageName());`) && !t[EXAMPLE_REL].includes('com.getcapacitor.app'), '🔴 EXAMPLE-TEST: the instrumented test expects the bundle id');
    A.apply(dir, { ...RUN, png: true }); assert.deepStrictEqual(tree(dir), t, 'idempotent with the icons');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const dir2 = scratch();
  try {
    const p = path.join(dir2, 'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml'); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('@mipmap/ic_launcher_foreground', '@drawable/hand_made'));
    const before = tree(dir2); assert.throws(() => A.apply(dir2, RUN), /ic_launcher\.xml: neither/, '🔴 ICON-ANDROID: a customized adaptive icon is refused'); assert.deepStrictEqual(tree(dir2), before, 'nothing written');
  } finally { fs.rmSync(dir2, { recursive: true, force: true }); }
}
ok('C-4 icons: Android adaptive (Celeste background, the mark foreground, the themed monochrome layer) + the legacy xxxhdpi icon, no template density left; iOS AppIcon Any/Dark/Tinted at 1024; PrivacyInfo.xcprivacy placed; a customized icon refused');
assert.throws(() => A.apply(fs.mkdtempSync(path.join(os.tmpdir(), 'capp-empty-')), RUN), /absent — run `npx cap add` first/, 'nothing is applied onto a project that does not exist');
assert.strictEqual(deps['@capacitor/status-bar'] && deps['@capacitor/status-bar'].split('.')[0], deps['@capacitor/core'].split('.')[0], '🔴 @capacitor/status-bar on the core\'s major (style only — §4)');
ok('apply() onto the REAL template layout: all-or-nothing preflight (a re-parented theme, a missing / customized file ⇒ refused, NO file changed), containment (a symlink escape ⇒ refused, the outside untouched), idempotent; status-bar pinned');
// ── C-4 iOS (advisor GO 12-08, PLAN-capp-push-r1 §1/§Q6): the iOS project as the app needs it, applied at `cap add ios` ──
{
  // (G) the Firebase app registrations never enter git — BOTH platforms, ONE place (customer-app-native/.gitignore); the android/.gitignore line is commented out
  const cg = fs.readFileSync(path.join(P, '.gitignore'), 'utf8').split('\n');
  assert.ok(cg.includes('**/google-services.json') && cg.includes('**/GoogleService-Info.plist'), '🔴 C4I-GIT: customer-app-native/.gitignore ignores both Firebase registrations');
  const git = (args) => require('child_process').spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  for (const rel of ['customer-app-native/android/app/google-services.json', 'customer-app-native/ios/App/App/GoogleService-Info.plist']) assert.strictEqual(git(['check-ignore', '-q', '--no-index', rel]).status, 0, `🔴 C4I-GIT: ${rel} is ignored`);
  const tracked = git(['ls-files', '-z']).stdout.split('\0').filter((f) => /(^|\/)(google-services\.json|GoogleService-Info\.plist)$/.test(f));
  assert.deepStrictEqual(tracked, [], '🔴 C4I-GIT: no Firebase registration is tracked anywhere in the repo');
}
ok('C4I-GIT: google-services.json and GoogleService-Info.plist are gitignored (both platforms, one place) and tracked nowhere');
{
  const dir = scratch();
  try {
    A.apply(dir, { ...RUN, png: true });
    const t = tree(dir), ad = t['ios/App/App/AppDelegate.swift'] || '', pl = t['ios/App/App/Info.plist'] || '', pbx = t['ios/App/App.xcodeproj/project.pbxproj'] || '', ent = t['ios/App/App/App.entitlements'] || '';
    // (A) PUSH-GATE (iOS, ≡ Android's Codex #596 P2-1): Firebase is configured ONLY when the app bundles its registration — without it,
    // FirebaseApp.configure() aborts at launch; and no Firebase call runs before that check
    const launch = (ad.match(/didFinishLaunchingWithOptions[^{]*\{([\s\S]*?)\n    \}/) || [])[1] || '';
    assert.ok(/Bundle\.main\.path\(forResource: "GoogleService-Info", ofType: "plist"\) != nil/.test(launch), '🔴 C4I-GATE: Firebase readiness = GoogleService-Info.plist is in the bundle');
    assert.strictEqual(ad.split('FirebaseApp.configure()').length - 1, 1, '🔴 C4I-GATE: configured in ONE place');
    assert.ok(launch.indexOf('FirebaseApp.configure()') > launch.indexOf('GoogleService-Info'), '🔴 C4I-GATE: configure() only inside the readiness check');
    // (B) the FCM hand-off: APNs token → Messaging; the FCM token (a String) posted to the pinned plugin; never a Firebase call when not ready
    const reg = (ad.match(/didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data\) \{([\s\S]*?)\n    \}/) || [])[1] || '';
    assert.ok(/guard firebaseReady else \{[^}]*capacitorDidFailToRegisterForRemoteNotifications[^}]*return \}/.test(reg), '🔴 C4I-FCM: not configured ⇒ registration FAILS closed (no Firebase call)');
    assert.ok(reg.indexOf('guard firebaseReady') < reg.indexOf('Messaging.messaging()') && reg.includes('Messaging.messaging().apnsToken = deviceToken'), '🔴 C4I-FCM: the APNs token handed to Messaging, after the gate');
    assert.ok(/Messaging\.messaging\(\)\.token \{ token, error in[\s\S]*post\(name: \.capacitorDidRegisterForRemoteNotifications, object: token\)/.test(reg), '🔴 C4I-FCM: the FCM token (a String) is what the plugin receives');
    assert.ok(/didFailToRegisterForRemoteNotificationsWithError error: Error\) \{\s*NotificationCenter\.default\.post\(name: \.capacitorDidFailToRegisterForRemoteNotifications, object: error\)/.test(ad), '🔴 C4I-FCM: an APNs failure reaches the plugin');
    const PLUG = fs.readFileSync(path.join(P, 'node_modules', '@capacitor', 'push-notifications', 'ios', 'Sources', 'PushNotificationsPlugin', 'PushNotificationsPlugin.swift'), 'utf8');
    assert.ok(/else if let stringToken = notification\.object as\? String \{\s*notifyListeners\("registration"/.test(PLUG), 'premise: the pinned plugin reports a String token as its «registration»');
    // (S) C4I-SCENE (UIScene slice, advisor 12-09): iOS 27 refuses to launch an app without the UIScene lifecycle («Application failed to
    // launch: UIScene», slot B 12-09). Capacitor 8.6.3's own template adopts it: Info.plist's scene manifest names the SceneDelegate, the
    // AppDelegate hands every scene session to it, and the SceneDelegate forwards URL opens / user activities to plugins through
    // SceneDelegateProxy (the AppDelegate's open-url / continue methods are no longer called under scenes, so the template drops them).
    // The SceneDelegate's bridge is OURS — ThemedBridgeViewController (PageBackground before the CSS; the AppSettings plugin), never the
    // stock CAPBridgeViewController (it would replace the storyboard's themed window)
    const sd = t['ios/App/App/SceneDelegate.swift'] || '';
    assert.ok(sd, '🔴 C4I-SCENE: SceneDelegate.swift is in the App folder');
    assert.ok(/<key>UIApplicationSceneManifest<\/key>[\s\S]*?<key>UISceneDelegateClassName<\/key>\s*<string>\$\(PRODUCT_MODULE_NAME\)\.SceneDelegate<\/string>/.test(pl), '🔴 C4I-SCENE: Info.plist declares the scene manifest → App.SceneDelegate');
    assert.ok(/<key>UIApplicationSupportsMultipleScenes<\/key>\s*<false\/>/.test(pl), '🔴 C4I-SCENE: one scene (no multi-window)');
    assert.ok(/configurationForConnecting connectingSceneSession: UISceneSession[\s\S]*?config\.delegateClass = SceneDelegate\.self/.test(ad), '🔴 C4I-SCENE: the AppDelegate hands each scene session to SceneDelegate');
    assert.strictEqual(sd.split('window?.rootViewController = ThemedBridgeViewController()').length - 1, 1, '🔴 C4I-SCENE: the scene\'s bridge is ThemedBridgeViewController');
    assert.ok(!sd.includes('CAPBridgeViewController()'), '🔴 C4I-SCENE: no stock CAPBridgeViewController in the scene');
    for (const fwd of ['SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)', 'SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)', 'SceneDelegateProxy.shared.scene(scene, continue: userActivity)']) assert.ok(sd.includes(fwd), `🔴 C4I-SCENE: the SceneDelegate forwards ${fwd.slice(32, 60)}… to plugins`);
    // (C) C4I-COLD (Codex #790 P1): a push TAPPED while the app is killed must reach pushNotificationActionPerformed. Apple: the
    // notification-center delegate must be set before launch finishes — Capacitor's router is only installed when the bridge loads
    // (inside the scene, after launch), so the app's NotificationGate is the delegate from didFinishLaunching; the scene's
    // connectionOptions.notificationResponse is captured too; both feed ONE once-per-(notification, action) queue that replays into
    // the bridge's router when the bridge is ready (the plugin then retains the event until JS listens) — never twice
    assert.ok(launch.includes('UNUserNotificationCenter.current().delegate = NotificationGate.shared'), '🔴 C4I-COLD: the gate is the notification-center delegate before launch finishes');
    assert.ok(launch.indexOf('UNUserNotificationCenter.current().delegate = NotificationGate.shared') < launch.indexOf('if Bundle.main.path(forResource: "GoogleService-Info"'), '🔴 C4I-COLD: …unconditionally (not behind the Firebase registration)');
    const willConnect = (sd.match(/willConnectTo session: UISceneSession, options connectionOptions: UIScene\.ConnectionOptions\) \{([\s\S]*?)\n    \}/) || [])[1] || '';
    assert.ok(willConnect.includes('if let response = connectionOptions.notificationResponse { NotificationGate.shared.received(response) }'), '🔴 C4I-COLD: the scene hands its launch notificationResponse to the gate');
    const didLoad = (t['ios/App/App/ThemedBridgeViewController.swift'] || '').match(/func capacitorDidLoad\(\) \{([\s\S]*?)\n    \}/) || [];
    assert.ok((didLoad[1] || '').includes('if let router = bridge?.notificationRouter { NotificationGate.shared.attach(router) }'), '🔴 C4I-COLD: the bridge, once its plugins are loaded, attaches its router to the gate (the replay point)');
    const gate = (ad.match(/final class NotificationGate[\s\S]*?\n\}/) || [])[0] || '';
    assert.ok(/didReceive response: UNNotificationResponse[\s\S]*?self\.received\(response\)/.test(gate), '🔴 C4I-COLD: every didReceive goes through the once-queue (the dedupe covers the normal path too)');
    assert.ok(/willPresent notification: UNNotification[\s\S]*?router\.userNotificationCenter\(center, willPresent: notification, withCompletionHandler: completionHandler\)/.test(gate), '🔴 C4I-COLD: foreground presentation still goes to the plugin (via the router)');
    assert.ok(gate.includes('otherwise: { completionHandler([.banner, .list, .sound]) }'), '🔴 C4I-COLD: before the bridge a foreground push is presented with the system defaults (the customer sees it)');
    assert.ok(gate.includes('deliveryKey(id: $0.notification.request.identifier, action: $0.actionIdentifier, date: $0.notification.date.timeIntervalSince1970)'), '🔴 C4I-COLD: one key per DELIVERY (id + action + delivery date), from the real response fields');
    // (P) Info.plist: background remote notifications; FCM auto-init OFF (only register() mints a token — Codex #596 P2-2 on Android);
    // Firebase's AppDelegate swizzling OFF (the hand-off above is explicit); Capacitor's own keys kept (cap sync skips a plist with CAPACITOR_DEBUG)
    const key = (k) => (pl.match(new RegExp(`<key>${k}</key>\\s*(<(?:true|false)/>|<array>[\\s\\S]*?</array>|<string>[\\s\\S]*?</string>)`)) || [])[1] || null;
    assert.ok(/<array>\s*<string>remote-notification<\/string>\s*<\/array>/.test(key('UIBackgroundModes') || ''), '🔴 C4I-PLIST: UIBackgroundModes = remote-notification');
    assert.strictEqual(key('FirebaseMessagingAutoInitEnabled'), '<false/>', '🔴 C4I-PLIST: FCM auto-init off');
    assert.strictEqual(key('FirebaseAppDelegateProxyEnabled'), '<false/>', '🔴 C4I-PLIST: no Firebase swizzling (explicit hand-off)');
    assert.ok(pl.includes('<key>CAPACITOR_DEBUG</key>') && pl.includes(`<string>${cfg.appName}</string>`), 'Capacitor\'s keys and the app name kept');
    // the location usage string (owner copy O-8): from ONE source (native-assets/ios/usage-strings.json); unset ⇒ no key, set ⇒ written once
    const US = JSON.parse(fs.readFileSync(path.join(NA, 'ios', 'usage-strings.json'), 'utf8'));
    assert.deepStrictEqual(Object.keys(US), ['NSLocationWhenInUseUsageDescription'], 'the one usage string the app needs (navigator.geolocation)');
    assert.strictEqual(pl.includes('NSLocationWhenInUseUsageDescription'), typeof US.NSLocationWhenInUseUsageDescription === 'string', '🔴 C4I-PLIST: the location string iff its copy is set');
    // …and the unset case stays covered now the real copy is set: no copy (null) or a blank one writes no key (a throw counts as written)
    for (const v of [null, '  ']) assert.ok(!(() => { try { return A.patchInfoPlist(CAP_IOS.plist, { NSLocationWhenInUseUsageDescription: v }).includes('NSLocationWhenInUseUsageDescription'); } catch (e) { return true; } })(), '🔴 C4I-PLIST: the location string iff its copy is set');
    // OWNER 12-09 (O-8, DECISIONS): the exact location sentence — set, and in the COMMITTED project's Info.plist as the app shows it
    assert.strictEqual(US.NSLocationWhenInUseUsageDescription, 'Usamos tu ubicación para marcar dónde entregamos tu pedido.', '🔴 C4I-O8: the location sentence is the owner\'s exact copy (12-09)');
    assert.ok(fs.readFileSync(path.join(P, 'ios', 'App', 'App', 'Info.plist'), 'utf8').includes('<key>NSLocationWhenInUseUsageDescription</key>\n\t<string>Usamos tu ubicación para marcar dónde entregamos tu pedido.</string>'), '🔴 C4I-O8: the committed Info.plist carries it');
    const withCopy = A.patchInfoPlist(CAP_IOS.plist, { NSLocationWhenInUseUsageDescription: 'Usamos tu ubicación & <dirección>' });
    assert.strictEqual(withCopy.split('<key>NSLocationWhenInUseUsageDescription</key>').length - 1, 1, '🔴 C4I-PLIST: a set copy is written once');
    assert.ok(withCopy.includes('<string>Usamos tu ubicación &amp; &lt;dirección&gt;</string>'), '🔴 C4I-PLIST: XML-escaped');
    // (E) the push entitlement (Xcode's automatic signing turns it to production at an App Store export)
    assert.ok(/<key>aps-environment<\/key>\s*<string>development<\/string>/.test(ent), '🔴 C4I-ENT: App.entitlements declares aps-environment');
    // (X) project.pbxproj: every file apply() places that Xcode must compile / bundle is IN the App target; the entitlements wired in
    // both configurations; FirebaseMessaging linked from firebase-ios-sdk at an EXACT version; the registration copied only when present
    const sect = (name) => (pbx.match(new RegExp(`/\\* Begin ${name} section \\*/([\\s\\S]*?)/\\* End ${name} section \\*/`)) || [])[1] || '';
    const phase = (n) => (sect(`PBX${n}BuildPhase`).match(/files = \(([\s\S]*?)\);/) || [])[1] || '';
    for (const f of Object.keys(t).filter((k) => k.startsWith('ios/App/App/') && k.endsWith('.swift'))) assert.ok(phase('Sources').includes(`/* ${path.basename(f)} in Sources */`), `🔴 C4I-PBX: ${path.basename(f)} is compiled (in the App target's Sources)`);
    assert.ok(phase('Resources').includes('/* PrivacyInfo.xcprivacy in Resources */'), '🔴 C4I-PBX: the privacy manifest is bundled');
    assert.strictEqual(pbx.split('ENABLE_USER_SCRIPT_SANDBOXING = NO;').length - 1, 2, '🔴 C4I-PBX: the optional copy is allowed to read its (undeclared) input — script sandboxing off in Debug AND Release');
    assert.strictEqual(pbx.split('CODE_SIGN_ENTITLEMENTS = App/App.entitlements;').length - 1, 2, '🔴 C4I-PBX: the entitlements in the App target\'s Debug AND Release');
    const remote = sect('XCRemoteSwiftPackageReference');
    assert.ok(/repositoryURL = "https:\/\/github\.com\/firebase\/firebase-ios-sdk";\s*requirement = \{\s*kind = exactVersion;\s*version = 13\.2\.0;\s*\};/.test(remote), '🔴 C4I-PBX: firebase-ios-sdk pinned EXACTLY at 13.2.0');
    assert.ok(/productName = FirebaseMessaging;/.test(sect('XCSwiftPackageProductDependency')) && phase('Frameworks').includes('/* FirebaseMessaging in Frameworks */'), '🔴 C4I-PBX: FirebaseMessaging linked into the App');
    assert.ok((pbx.match(/packageProductDependencies = \(([\s\S]*?)\);/) || [])[1].includes('/* FirebaseMessaging */'), '🔴 C4I-PBX: …as the App target\'s product dependency');
    assert.strictEqual(A.FIREBASE_IOS.minIOS, (pbx.match(/IPHONEOS_DEPLOYMENT_TARGET = ([0-9.]+);/) || [])[1], 'premise: Firebase\'s minimum iOS = the project\'s deployment target (13.2.0: iOS 15)');
    const sh = sect('PBXShellScriptBuildPhase');
    // the copy step RUN as Xcode runs it (its shellScript, unescaped from the project file), in both configurations, with and without the
    // registration: Debug tolerates its absence (dev / simulator builds); Release FAILS without it (advisor 12-08: a store / TestFlight
    // build can never ship without push) — copied whenever present
    const script = ((sh.match(/shellScript = "((?:[^"\\]|\\.)*)";/) || [])[1] || '').replace(/\\(["\\n])/g, (_, c) => (c === 'n' ? '\n' : c));
    assert.ok(script.includes('GoogleService-Info.plist'), 'premise: the copy step\'s script');
    for (const [conf, present, wantRc, copied] of [['Debug', false, 0, false], ['Debug', true, 0, true], ['Release', false, 'fail', false], ['Release', true, 0, true]]) {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'capp-copystep-'));
      try {
        fs.mkdirSync(path.join(d, 'src', 'App'), { recursive: true }); fs.mkdirSync(path.join(d, 'out', 'App.app'), { recursive: true });
        if (present) fs.writeFileSync(path.join(d, 'src', 'App', 'GoogleService-Info.plist'), '<plist/>');
        const r = require('child_process').spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', SRCROOT: path.join(d, 'src'), BUILT_PRODUCTS_DIR: path.join(d, 'out'), UNLOCALIZED_RESOURCES_FOLDER_PATH: 'App.app', CONFIGURATION: conf } });
        if (wantRc === 'fail') {
          assert.notStrictEqual(r.status, 0, `🔴 C4I-RELEASE: a ${conf} build WITHOUT GoogleService-Info.plist fails`);
          assert.match(r.stdout + r.stderr, /^error: .*GoogleService-Info\.plist/m, `🔴 C4I-RELEASE: …with an Xcode «error:» line naming the file`);
        } else assert.strictEqual(r.status, 0, `🔴 C4I-PBX: a ${conf} build ${present ? 'with' : 'without'} the registration succeeds (${r.stderr})`);
        assert.strictEqual(fs.existsSync(path.join(d, 'out', 'App.app', 'GoogleService-Info.plist')), copied, `🔴 C4I-PBX: the registration is copied iff present (${conf})`);
      } finally { fs.rmSync(d, { recursive: true, force: true }); }
    }
    // structural: every new object id is a fresh 24-hex id and every id referenced is defined (no dangling reference)
    const defined = new Set([...pbx.matchAll(/^\t\t([0-9A-F]{24}) (?:\/\*[^*]*\*\/ )?= \{/gm)].map((m) => m[1]));
    const used = new Set([...pbx.matchAll(/\b([0-9A-F]{24})\b/g)].map((m) => m[1]));
    assert.deepStrictEqual([...used].filter((id) => !defined.has(id) && id !== '504EC2FC1FED79650016851F' && !defined.has(id)), [], '🔴 C4I-PBX: no dangling object id');
    assert.strictEqual([...pbx.matchAll(/^\t\t([0-9A-F]{24}) /gm)].length, defined.size, '🔴 C4I-PBX: no duplicate object id');
    A.apply(dir, { ...RUN, png: true }); assert.deepStrictEqual(tree(dir), t, 'idempotent with the iOS project');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // drift: a hand-edited project file is refused, nothing written
  const dir3 = scratch();
  try {
    const p = path.join(dir3, 'ios/App/App.xcodeproj/project.pbxproj'); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('SWIFT_VERSION = 5.0;', 'SWIFT_VERSION = 6.0;'));
    const before = tree(dir3); assert.throws(() => A.apply(dir3, RUN), /project\.pbxproj: neither/, '🔴 C4I-PBX: a hand-edited project is refused'); assert.deepStrictEqual(tree(dir3), before, '🔴 nothing written');
  } finally { fs.rmSync(dir3, { recursive: true, force: true }); }
}
ok('C-4 iOS: UIScene (C4I-SCENE: the scene manifest → SceneDelegate, the themed bridge, URL opens via SceneDelegateProxy), PUSH-GATE (Firebase only with its registration), the FCM hand-off (a String token to the pinned plugin), Info.plist (remote-notification, auto-init + swizzling off, the location string from one source), the push entitlement, project.pbxproj (every placed .swift compiled, the privacy manifest bundled, entitlements ×2, FirebaseMessaging 13.2.0 exact, the registration copied if present — Release FAILS without it, Debug tolerates; no dangling id); drift refused');
{
  // C4I-COLD-RUN (Codex #790 P1, #791): the gate's logic is REAL Swift, compiled and run here (swiftc), never pattern-matched — the
  // GATE-CORE block of the shipped AppDelegate, cut verbatim; NotificationGate is UIKit glue over it (its wiring: C4I-COLD above).
  // Driven with a fake router (a class, held weakly like Capacitor's) and fake responses (id, action, delivery date)
  const cp = require('child_process'), src = fs.readFileSync(path.join(NA, 'ios', 'App', 'AppDelegate.swift'), 'utf8');
  const core = (src.match(/\/\/ GATE-CORE begin\n([\s\S]*?)\/\/ GATE-CORE end\n/) || [])[1];
  assert.ok(core && core.includes('final class DeliveryGate<Response, Router: AnyObject>'), 'premise: the shipped AppDelegate carries the GATE-CORE');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'capp-gate-'));
  try {
    fs.writeFileSync(path.join(d, 'core.swift'), core);
    fs.writeFileSync(path.join(d, 'main.swift'), [
      'struct R { let id: String; let action: String; let date: Double }',
      'final class Router { let name: String; init(_ n: String) { name = n } }',
      'final class Out { var v: [String] = [] }',
      'func gate(_ out: Out) -> DeliveryGate<R, Router> {',
      '  DeliveryGate<R, Router>(key: { DeliveryGate<R, Router>.deliveryKey(id: $0.id, action: $0.action, date: $0.date) }, deliver: { r, x in out.v.append("\\(r.name):\\(x.id):\\(x.action)") })',
      '}',
      'func run(_ name: String, _ body: (DeliveryGate<R, Router>, Out) -> Void) { let out = Out(); body(gate(out), out); print("\\(name)=\\(out.v.joined(separator: ","))") }',
      'let A = Router("A"), B = Router("B")',
      'run("replay") { g, _ in g.offer(R(id: "n1", action: "tap", date: 1)); g.attach(A) }',
      'run("dedupe") { g, _ in let x = R(id: "n1", action: "tap", date: 1); g.offer(x); g.offer(x); g.attach(A); g.offer(x) }',
      'run("live") { g, _ in g.attach(A); g.offer(R(id: "n2", action: "tap", date: 2)); g.offer(R(id: "n2", action: "tap", date: 2)) }',
      'run("redelivery") { g, _ in g.attach(A); g.offer(R(id: "n3", action: "tap", date: 3)); g.offer(R(id: "n3", action: "tap", date: 4)) }',
      'run("actions") { g, _ in g.offer(R(id: "n4", action: "tap", date: 5)); g.offer(R(id: "n4", action: "dismiss", date: 5)); g.attach(A) }',
      'run("reattach") { g, _ in g.offer(R(id: "n5", action: "tap", date: 6)); g.attach(A); g.attach(B); g.offer(R(id: "n6", action: "tap", date: 7)) }',
      'run("routergone") { g, _ in var gone: Router? = Router("G"); g.attach(gone!); gone = nil; g.offer(R(id: "n7", action: "tap", date: 8)); g.attach(B); g.attach(B) }',
      'run("present") { g, out in var gone: Router? = Router("G"); let say = { (s: String) in out.v.append(s) }',
      '  g.present(forward: { say("fwd:\\($0.name)") }, otherwise: { say("defaults") }); g.attach(gone!); g.present(forward: { say("fwd:\\($0.name)") }, otherwise: { say("defaults") })',
      '  gone = nil; g.present(forward: { say("fwd:\\($0.name)") }, otherwise: { say("defaults") }) }',
    ].join('\n') + '\n');
    const c = cp.spawnSync('swiftc', ['-O', '-o', path.join(d, 'gate'), path.join(d, 'core.swift'), path.join(d, 'main.swift')], { encoding: 'utf8' });
    assert.strictEqual(c.status, 0, `premise: the GATE-CORE compiles (${c.stderr.slice(-600)})`);
    const r = cp.spawnSync(path.join(d, 'gate'), { encoding: 'utf8' }), got = Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
    assert.strictEqual(got.replay, 'A:n1:tap', '🔴 C4I-COLD-RUN replay: a response held before the bridge is ready is delivered when it attaches');
    assert.strictEqual(got.dedupe, 'A:n1:tap', '🔴 C4I-COLD-RUN dedupe: one delivery via the scene + the delegate (+ a late repeat) is ONE event');
    assert.strictEqual(got.live, 'A:n2:tap', '🔴 C4I-COLD-RUN live: after attach a delivery goes straight through, once');
    assert.strictEqual(got.redelivery, 'A:n3:tap,A:n3:tap', '🔴 C4I-COLD-RUN redelivery: a LATER delivery reusing the id (another date) is a second event');
    assert.strictEqual(got.actions, 'A:n4:tap,A:n4:dismiss', '🔴 C4I-COLD-RUN actions: two actions on one notification are two events, in order');
    assert.strictEqual(got.reattach, 'A:n5:tap,B:n6:tap', '🔴 C4I-COLD-RUN reattach: a bridge reload never replays what was already delivered');
    assert.strictEqual(got.routergone, 'B:n7:tap', '🔴 C4I-COLD-RUN routergone: with the router released (scene torn down) a response is HELD and delivered once at the next attach');
    assert.strictEqual(got.present, 'defaults,fwd:G,defaults', '🔴 C4I-COLD-RUN present: no live router ⇒ the system defaults; a live one ⇒ the plugin decides');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}
ok('C4I-COLD-RUN: the gate core, compiled and run — held until a LIVE router, replayed once; one event per delivery (scene + delegate) yet a reused id with a new date delivers again; a released router holds, never drops; presentation falls back to the system defaults');
{
  // C4I-COMMITTED (advisor 12-08): the COMMITTED iOS project is exactly what the real writers produce — the pinned CLI's own `cap add ios`
  // (run for real in a scratch copy of this project) and then apply() — file for file, byte for byte; git's own ignore rules drop the
  // generated web copy. --preserve-symlinks: a symlinked node_modules resolves as the npm layout does (Package.swift's relative paths).
  const cp = require('child_process'), d = fs.mkdtempSync(path.join(os.tmpdir(), 'capp-iosproj-'));
  try {
    for (const f of ['package.json', 'capacitor.config.json']) fs.copyFileSync(path.join(P, f), path.join(d, f));
    fs.symlinkSync(path.join(P, 'node_modules'), path.join(d, 'node_modules'));
    fs.mkdirSync(path.join(d, cfg.webDir)); fs.writeFileSync(path.join(d, cfg.webDir, 'index.html'), '<!doctype html>');
    const r = cp.spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', path.join(d, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor'), 'add', 'ios'], { cwd: d, encoding: 'utf8', env: { ...process.env, CI: '1' } });
    assert.strictEqual(r.status, 0, `premise: the pinned CLI's \`cap add ios\` ran (${(r.stdout + r.stderr).slice(-400)})`);
    A.apply(d, { appId: cfg.appId, appName: cfg.appName, android: false, ios: true, png: true });
    const walk = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const q = path.join(dir, e.name); if (e.isDirectory()) walk(q, out); else out.push(path.relative(d, q)); } return out; };
    const made = walk(path.join(d, 'ios')).map((f) => `customer-app-native/${f}`).sort();
    const ignored = new Set(cp.spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: ROOT, input: made.join('\n') + '\n', encoding: 'utf8' }).stdout.split('\n').filter(Boolean));
    assert.ok(made.some((f) => ignored.has(f) && f.includes('/App/App/public/')), 'premise: the generated web copy is ignored by git\'s own rules');
    const want = made.filter((f) => !ignored.has(f));
    const committed = cp.spawnSync('git', ['ls-files', 'customer-app-native/ios'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();
    assert.deepStrictEqual(committed, want, '🔴 C4I-COMMITTED: the committed iOS project has exactly the files the real `cap add ios` + apply produce');
    for (const f of want) assert.ok(fs.readFileSync(path.join(d, f.slice('customer-app-native/'.length))).equals(fs.readFileSync(path.join(ROOT, f))), `🔴 C4I-COMMITTED: ${f.slice('customer-app-native/'.length)} = the real writers' bytes`);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}
ok('C4I-COMMITTED: the committed iOS project = the pinned CLI\'s real `cap add ios` + apply, file for file and byte for byte (relative node_modules paths)');
assert.deepStrictEqual(settingsReds, [], `🔴 SETTINGS: ${settingsReds.join(' | ')}`);
console.log(`native-project: OK (${n})`);
