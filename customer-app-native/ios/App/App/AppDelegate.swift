import UIKit
import Capacitor
import FirebaseCore
import FirebaseMessaging

// C-4 iOS (PLAN-capp-push-r1 §1 / §Q6): Capacitor 8.4.0's AppDelegate + the documented «Push with Firebase» hand-off, so iOS registers an
// FCM token (one sender serves both platforms). platform/native/apply-native-assets.js puts this file in place of the template's.
// PUSH-GATE (≡ Android's, Codex #596 P2-1): Firebase exists ONLY when the app bundles its registration (GoogleService-Info.plist, owner
// O-4, never in git) — without it Firebase's configure aborts at launch, so it is never called and a registration fails closed.
// FCM auto-init and Firebase's AppDelegate swizzling are off (Info.plist): only the plugin's register() leads to a token.
@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var firebaseReady = false

    private enum PushGate: Error { case notConfigured, noToken }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        if Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil {
            FirebaseApp.configure()
            firebaseReady = true
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
    }

    func applicationWillTerminate(_ application: UIApplication) {
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

    // the APNs token → Messaging → the FCM token, posted as a String (the pinned plugin reports it as its «registration»)
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard firebaseReady else { NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: PushGate.notConfigured); return }
        Messaging.messaging().apnsToken = deviceToken
        Messaging.messaging().token { token, error in
            if let token = token {
                NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: token)
            } else {
                NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error ?? PushGate.noToken)
            }
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

}
