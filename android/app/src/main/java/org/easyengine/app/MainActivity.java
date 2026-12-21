package org.easyengine.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * easy-engine Android shell.
 *
 * A thin WebView container: all game logic, rendering and AI live in the web app, so the app itself
 * rarely needs an update. The shell loads the remote site; if the network is unavailable (or the
 * site fails to load) it falls back to the web app bundled in assets/public. Immersive landscape,
 * screen-on, back handling and WebGL are configured natively here.
 */
public class MainActivity extends Activity {

    /** Remote entry point (the web app). Override with: adb shell ... or the in-app long-press menu. */
    private static final String DEFAULT_URL = "https://easy-game.sandbox.fenjin.org/shell.html";
    /** Virtual https origin used to serve the bundled offline copy (same-origin, so wasm/fetch work). */
    private static final String LOCAL_ORIGIN = "https://appassets.androidplatform.net";
    private static final String LOCAL_HOME = LOCAL_ORIGIN + "/shell.html";
    private static final String PREFS = "easy_engine";
    private static final String PREF_URL = "remote_url";

    private WebView web;
    private FrameLayout root;
    private long lastBackPress = 0L;
    private boolean showingFallback = false;
    private String remoteUrl;

    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html");
        MIME.put("htm", "text/html");
        MIME.put("js", "text/javascript");
        MIME.put("mjs", "text/javascript");
        MIME.put("json", "application/json");
        MIME.put("wasm", "application/wasm");
        MIME.put("png", "image/png");
        MIME.put("svg", "image/svg+xml");
        MIME.put("css", "text/css");
        MIME.put("map", "application/json");
        MIME.put("webmanifest", "application/manifest+json");
        MIME.put("ico", "image/x-icon");
        MIME.put("txt", "text/plain");
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Keep the screen on while playing; hide the status/navigation bars (immersive full-screen).
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            getWindow().getAttributes().layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#FBF6EF"));
        root.setFitsSystemWindows(false);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#FBF6EF"));
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        goImmersive();

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String saved = prefs.getString(PREF_URL, null);
        remoteUrl = (saved != null && !saved.isEmpty()) ? saved : DEFAULT_URL;
        // Allow adb / launcher override: am start -a android.intent.action.VIEW -d <url>
        if (getIntent() != null && getIntent().getData() != null) {
            String data = getIntent().getData().toString();
            if (data.startsWith("http://") || data.startsWith("https://")) remoteUrl = data;
        }
        // Long-press anywhere on an empty area (or press the menu key) to edit the server address.
        web.setOnLongClickListener(v -> { showServerDialog(); return true; });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            s.setForceDark(WebSettings.FORCE_DARK_OFF);
        }
        web.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);

        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String scheme = u.getScheme() == null ? "" : u.getScheme();
                if (scheme.equals("http") || scheme.equals("https")) return false;
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u != null && LOCAL_ORIGIN.equals(u.getScheme() + "://" + u.getHost())) {
                    return serveAsset(u.getPath());
                }
                return null;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    loadFallback();
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (request != null && request.isForMainFrame() && errorResponse != null && errorResponse.getStatusCode() >= 500) {
                    loadFallback();
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // Keep the web app on a phone-friendly viewport; the web app itself handles fullscreen.
                hideSystemBars();
            }
        });

        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
        } else {
            loadRemote();
        }
    }

    private void loadRemote() {
        showingFallback = false;
        web.loadUrl(remoteUrl);
    }

    private void loadFallback() {
        if (showingFallback) return;
        showingFallback = true;
        web.loadUrl(LOCAL_HOME);
        Toast.makeText(this, "离线模式：正在使用内置游戏包", Toast.LENGTH_SHORT).show();
    }

    /** Serve a bundled file from assets/public (offline fallback copy of the web app). */
    private WebResourceResponse serveAsset(String path) {
        String rel = path == null ? "/" : path;
        if (rel.equals("/") || rel.isEmpty()) rel = "/shell.html";
        String name = rel.startsWith("/") ? rel.substring(1) : rel;
        if (name.contains("..")) return null;
        if (name.isEmpty() || name.endsWith("/")) name += "shell.html";
        try {
            InputStream in = getAssets().open("public/" + name);
            String ext = "";
            int dot = name.lastIndexOf('.');
            if (dot >= 0) ext = name.substring(dot + 1).toLowerCase(Locale.ROOT);
            String mime = MIME.getOrDefault(ext, "application/octet-stream");
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("Access-Control-Allow-Origin", "*");
            WebResourceResponse r = new WebResourceResponse(mime, "utf-8", 200, "OK", headers, in);
            r.setStatusCodeAndReasonPhrase(200, "OK");
            return r;
        } catch (IOException e) {
            return null;
        }
    }

    private void showServerDialog() {
        final android.widget.EditText input = new android.widget.EditText(this);
        input.setText(remoteUrl);
        input.setSingleLine(true);
        new android.app.AlertDialog.Builder(this)
                .setTitle("服务器地址")
                .setView(input)
                .setPositiveButton("保存并加载", (d, w) -> {
                    String v = input.getText().toString().trim();
                    if (v.startsWith("http://") || v.startsWith("https://")) {
                        remoteUrl = v;
                        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(PREF_URL, v).apply();
                        loadRemote();
                    }
                })
                .setNeutralButton("使用内置离线包", (d, w) -> loadFallback())
                .setNegativeButton("取消", null)
                .show();
    }

    private void goImmersive() {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            w.setDecorFitsSystemWindows(false);
            WindowInsetsController c = w.getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            w.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN);
        }
    }

    private void hideSystemBars() {
        goImmersive();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) goImmersive();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        goImmersive();
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.stopLoading();
            web.setWebChromeClient(null);
            web.setWebViewClient(null);
            root.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        // Menu key opens the server / offline settings dialog (handy on devices with a keyboard).
        if (keyCode == KeyEvent.KEYCODE_MENU) {
            showServerDialog();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public void onBackPressed() {
        // Back: inside the game page go back to the library first; at the library press twice to exit.
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        String cur = web != null ? web.getUrl() : null;
        if (cur == null || !(cur.endsWith("/shell.html") || cur.endsWith("/shell.html?") || cur.contains("/shell.html?"))) {
            if (web != null) {
                if (showingFallback) web.loadUrl(LOCAL_HOME);
                else web.loadUrl(remoteUrl);
                return;
            }
        }
        long now = System.currentTimeMillis();
        if (now - lastBackPress < 2000) {
            super.onBackPressed();
        } else {
            lastBackPress = now;
            Toast.makeText(this, "再按一次返回键退出", Toast.LENGTH_SHORT).show();
        }
    }
}
