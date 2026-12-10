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
// scene's connectionOptions.notificationResponse, and delivers each tapped DELIVERY once to a LIVE bridge router (held until one
// attaches) — the push plugin then retains pushNotificationActionPerformed until JS listens.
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

// The notification-center delegate for the app's whole life (see COLD-START TAP above): UIKit glue only — every decision is made by
// DeliveryGate (below), which a test compiles and runs on its own.
final class NotificationGate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationGate()
    private let gate = DeliveryGate<UNNotificationResponse, NotificationRouter>(
        key: { DeliveryGate<UNNotificationResponse, NotificationRouter>.deliveryKey(id: $0.notification.request.identifier, action: $0.actionIdentifier, date: $0.notification.date.timeIntervalSince1970) },
        deliver: { router, response in router.userNotificationCenter(UNUserNotificationCenter.current(), didReceive: response, withCompletionHandler: {}) })

    // the scene's launch response, every didReceive
    func received(_ response: UNNotificationResponse) {
        onMain { self.gate.offer(response) }
    }

    // from ThemedBridgeViewController.capacitorDidLoad (the bridge's plugins are loaded)
    func attach(_ router: NotificationRouter) {
        onMain { self.gate.attach(router) }
    }

    // foreground: the plugin decides once the bridge is there; before that the system defaults (the customer still sees it)
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        onMain {
            self.gate.present(forward: { router in router.userNotificationCenter(center, willPresent: notification, withCompletionHandler: completionHandler) },
                              otherwise: { completionHandler([.banner, .list, .sound]) })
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

// GATE-CORE begin
// One tapped notification = one DELIVERY (its id + action + delivery date: the scene's launch response and the delegate's didReceive for
// the same delivery share all three; a later delivery reusing the id or collapse-id has a new date). Each delivery reaches a LIVE router
// once; with no live router (before the bridge, or after a scene teardown released it) it is held for the next attach. Main thread only.
final class DeliveryGate<Response, Router: AnyObject> {
    static func deliveryKey(id: String, action: String, date: Double) -> String { "\(id)|\(action)|\(date)" }

    private let key: (Response) -> String
    private let deliver: (Router, Response) -> Void
    private weak var router: Router?
    private var delivered = Set<String>()
    private var held: [Response] = []

    init(key: @escaping (Response) -> String, deliver: @escaping (Router, Response) -> Void) {
        self.key = key
        self.deliver = deliver
    }

    func offer(_ response: Response) {
        let k = key(response)
        guard !delivered.contains(k), !held.contains(where: { key($0) == k }) else { return }
        if let router = router {
            delivered.insert(k)
            deliver(router, response)
        } else {
            held.append(response)
        }
    }

    func attach(_ newRouter: Router) {
        router = newRouter
        let kept = held
        held = []
        kept.forEach(offer)
    }

    func present(forward: (Router) -> Void, otherwise: () -> Void) {
        if let router = router { forward(router) } else { otherwise() }
    }
}
// GATE-CORE end
