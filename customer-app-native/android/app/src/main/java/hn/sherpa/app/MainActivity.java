package hn.sherpa.app;

import android.content.res.Configuration;
import android.os.Bundle;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginLoadException;
import com.getcapacitor.PluginManager;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.List;

// PLAN-capp-dark-mode §4 (Codex r2 #2): the window colour alone does not colour the WebView — Capacitor's Bridge sets the WebView
// background only from its single-valued `backgroundColor` config, so it would draw white before the CSS. The WebView is painted
// with the THEME's page colour (@color/page_bg resolves through values-night/) after onCreate (before its first draw), on a
// configuration change (uiMode stays in configChanges: a theme switch does not recreate the activity) and on every resume.
public class MainActivity extends BridgeActivity {
    private void paintWebView() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().setBackgroundColor(ContextCompat.getColor(this, R.color.page_bg));
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppSettingsPlugin.class);   // «Abrir Ajustes» (Codex r1 P2-9) — a local plugin registers before the bridge starts
        super.onCreate(savedInstanceState);
        paintWebView();
    }

    // Codex #596 P2-1: push needs a Firebase app, made only from google-services.json (its Gradle step generates the google_app_id
    // resource that FirebaseOptions.fromResource reads). Without one, PushNotifications never reaches the bridge, so the web layer
    // sees no plugin and reports push unavailable; nothing can call FirebaseMessaging on an app that was never initialised.
    private boolean firebaseReady() {
        return getResources().getIdentifier("google_app_id", "string", getPackageName()) != 0;
    }

    @Override
    protected void load() {
        if (!firebaseReady()) {
            List<Class<? extends Plugin>> keep = new ArrayList<>();
            try {
                for (Class<? extends Plugin> c : new PluginManager(getAssets()).loadPluginClasses()) {
                    CapacitorPlugin a = c.getAnnotation(CapacitorPlugin.class);
                    if (a == null || !"PushNotifications".equals(a.name())) keep.add(c);
                }
            } catch (PluginLoadException ex) {
                Logger.error("Error loading plugins.", ex);
            }
            keep.add(AppSettingsPlugin.class);
            bridgeBuilder.setPlugins(keep);
        }
        super.load();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        paintWebView();
    }

    @Override
    public void onResume() {
        super.onResume();
        paintWebView();
    }
}
