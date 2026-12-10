import UIKit
import Capacitor
import FirebaseCore
import FirebaseMessaging
import UserNotifications

// C-4 iOS (PLAN-capp-push-r1 §1 / §Q6): Capacitor 8.6.3's AppDelegate + the documented «Push with Firebase» hand-off, so iOS registers an
// FCM token (one sender serves both platforms). platform/native/apply-native-assets.js puts this file in place of the template's.
// PUSH-GATE (≡ Android's, Codex #596 P2-1): Firebase exists ONLY when the app bundles its registration (GoogleService-Info.plist, owner
// O-4, never in git) — without it Firebase's configure aborts at launch, so it is never called and a registration fails closed.
// FCM auto-init and Firebase's AppDelegate swizzling are off (Info.plist): only the plugin's register() leads to a token.
// UIScene (advisor 12-09; iOS 27 refuses an app without it): as in the 8.6.3 template, every scene session goes to SceneDelegate, which
// forwards URL opens / user activities to plugins (SceneDelegateProxy) — the AppDelegate's open-url / continue methods are never called
// under scenes, so they are gone. Push registration stays here (UIApplication-level, unchanged by scenes).
// COLD-START TAP (Codex #790 P1): Apple requires the notification-center delegate BEFORE launch finishes; Capacitor's router is only
// installed when the bridge loads (inside the scene), so a tap that launched the app was lost. NotificationGate (below) is the delegate
// from didFinishLaunching (capacitor.config ios.handleApplicationNotifications = false: Capacitor never takes it), also receives the
// scene's connectionOptions.notificationResponse, and replays each (notification, action) ONCE into the bridge's router when the
// bridge is ready — the push plugin then retains pushNotificationActionPerformed until JS listens.
@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var firebaseReady = false

    private enum PushGate: Error { case notConfigured, noToken }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = NotificationGate.shared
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

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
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

// The notification-center delegate for the app's whole life (see COLD-START TAP above). Before the bridge is ready a response is kept;
// once attached, everything goes to Capacitor's router (willPresent straight through; didReceive through the once-queue).
final class NotificationGate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationGate()
    private weak var router: NotificationRouter?
    private let responses = PendingOnce<UNNotificationResponse>(key: { "\($0.notification.request.identifier)|\($0.actionIdentifier)" })

    // main thread: the scene's launch response, every didReceive
    func received(_ response: UNNotificationResponse) {
        onMain { self.responses.offer(response) }
    }

    // main thread, from ThemedBridgeViewController.capacitorDidLoad (the bridge's plugins are loaded)
    func attach(_ router: NotificationRouter) {
        onMain {
            self.router = router
            self.responses.attach { [weak self] response in
                guard let router = self?.router else { return }
                router.userNotificationCenter(UNUserNotificationCenter.current(), didReceive: response, withCompletionHandler: {})
            }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        onMain {
            if let router = self.router {
                router.userNotificationCenter(center, willPresent: notification, withCompletionHandler: completionHandler)
            } else {
                completionHandler([])
            }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        onMain {
            self.received(response)
            completionHandler()
        }
    }

    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }
}

// PENDING-ONCE begin
// Each key is delivered at most once: kept until a sink attaches, then replayed in order; after that, delivered as it arrives.
// Not thread-safe by itself: NotificationGate only touches it on the main thread.
final class PendingOnce<Item> {
    private let key: (Item) -> String
    private var seen = Set<String>()
    private var pending: [Item] = []
    private var sink: ((Item) -> Void)?

    init(key: @escaping (Item) -> String) { self.key = key }

    func offer(_ item: Item) {
        guard seen.insert(key(item)).inserted else { return }
        if let sink = sink { sink(item) } else { pending.append(item) }
    }

    func attach(_ newSink: @escaping (Item) -> Void) {
        sink = newSink
        let kept = pending
        pending = []
        kept.forEach(newSink)
    }
}
// PENDING-ONCE end
