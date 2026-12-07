package work.chat.android;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.net.http.SslError;
import android.webkit.JsResult;
import android.webkit.SslErrorHandler;
import org.json.JSONObject;
import android.content.Context;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

// The app is a WebView. Its start page (assets/start.html) reaches the PC (Line.reach: on this network,
// else through EasyTier); then it shows Work Chat itself, served by the PC (work/electron/phone.cjs)
// over https and kept in step with it over a WebSocket. The PC's address, its certificate's
// fingerprint and its network come from the QR code's "Open in Work Chat" (workchat://connect?...).
// The page outlives the window (ChatService): closing the window leaves it, connected, and the window
// opened again shows the same page; only the service's Exit ends it.
// Each folder of Chat's sidebar has a page of its own, kept with its line to the PC as she switches,
// as the PC keeps a window per folder (her report, 2026-12-07: a switch reloaded everything through
// the relay, slow, with a white flash): back to a folder shows its page at once. The last few are kept.
public class MainActivity extends Activity {
  private static final int PICK = 1;
  private static final String ALERTS = "replies"; // the alerts' channel, silent (Alerts plays the sound)
  private static final int KEPT = 4; // folders' pages kept, the one shown among them
  // Kept while the app's process runs: the page shown, each folder's (by its path, lower case; the
  // last used last), the context they run in (this window, or the app's while there is none), the
  // window on screen, and a picker's answer to come.
  private static WebView web;
  private static final java.util.LinkedHashMap<String, WebView> pages = new java.util.LinkedHashMap<>(8, 0.75f, true);
  private static MutableContextWrapper host;
  private static MainActivity current;
  private static ValueCallback<Uri[]> picking;
  private FrameLayout root;
  private SharedPreferences prefs;

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    current = this;
    prefs = getSharedPreferences("work-chat", MODE_PRIVATE);
    boolean moved = take(getIntent());
    root = new FrameLayout(this);
    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED)
      requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 2); // the line's notification, with its Exit
    try { startForegroundService(new Intent(this, ChatService.class)); } catch (Exception e) { }
    if (web != null) {
      host.setBaseContext(this);
      if (web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
      show();
      if (moved) restart();
      alerted(getIntent());
      return;
    }
    host = new MutableContextWrapper(this);
    // Its page can be inspected from the PC (chrome://inspect, or adb forward to the
    // webview_devtools_remote socket): it is reached only through adb, which already owns the phone.
    WebView.setWebContentsDebuggingEnabled(true);
    web = make();
    web.loadUrl("file:///android_asset/start.html");
    show();
    alerted(getIntent());
  }

  // A page: the PC's Chat (or the start page), with its own bridge.
  private static WebView make() {
    WebView w = new WebView(host);
    // Between two pages the window's own colour shows, Chat's dark or light (theme), not a WebView's white.
    w.setBackgroundColor(Color.TRANSPARENT);
    WebSettings s = w.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(true);
    s.setAllowUniversalAccessFromFileURLs(true); // the start page asks the PC over the network
    s.setMediaPlaybackRequiresUserGesture(false); // Chat's chime
    w.addJavascriptInterface(new Bridge(w), "WorkChat");
    w.setWebViewClient(new WebViewClient() {
      // The PC's own pages stay here; any other link opens in the phone's browser.
      @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
        Uri u = req.getUrl();
        // An app from the PC (Update to …) is a download: the phone's own browser takes it and installs it.
        boolean apk = u.getPath() != null && u.getPath().endsWith(".apk");
        if (!apk && ("file".equals(u.getScheme()) || ours(u))) return false;
        outside(u);
        return true;
      }
      // Work's own files: from the phone once fetched (Assets), as the WebView keeps none of the PC's.
      @Override public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
        return ours(req.getUrl()) ? Assets.serve(host.getApplicationContext(), req, Line.prefs(host).getString("fp", "")) : null;
      }
      // The PC's certificate, and only that one (its fingerprint came with the QR code).
      @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
        if (Line.pinned(error.getCertificate(), Line.prefs(view.getContext()).getString("fp", ""))) handler.proceed();
        else handler.cancel();
      }
    });
    // A download: the PC's own over its pinned line (Downloads), any other in the phone's browser
    // (a WebView downloads nothing by itself).
    w.setDownloadListener((url, agent, disposition, mime, length) -> {
      Uri u = Uri.parse(url);
      if (ours(u) && url.startsWith("https:")) Downloads.start(host.getApplicationContext(), url, android.webkit.URLUtil.guessFileName(url, disposition, mime), Line.prefs(host).getString("fp", ""));
      else outside(u);
    });
    // A file to attach in Chat or upload in Files: the phone's own picker.
    w.setWebChromeClient(new WebChromeClient() {
      // The page starts again by itself when the line is back: nothing asks to stay.
      @Override public boolean onJsBeforeUnload(WebView view, String url, String message, JsResult result) { result.confirm(); return true; }
      @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (picking != null) picking.onReceiveValue(null);
        if (current == null) return false;
        picking = callback;
        try { current.startActivityForResult(params.createIntent(), PICK); } catch (Exception e) { picking = null; return false; }
        return true;
      }
    });
    return w;
  }

  static String key(String folder) { return folder == null ? "" : folder.replaceAll("[\\\\/]+$", "").toLowerCase(java.util.Locale.ROOT); }

  // Another page in the window: the one shown goes on in the background (hidden to its page).
  private static void swap(WebView w) {
    if (w == web) return;
    WebView was = web;
    web = w;
    if (current != null) {
      if (was != null && was.getParent() == current.root) current.root.removeView(was);
      if (w.getParent() instanceof ViewGroup) ((ViewGroup) w.getParent()).removeView(w);
      current.root.addView(w, 0, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
      w.evaluateJavascript("document.documentElement.classList.contains('dark')", (d) -> { if (current != null) current.theme("true".equals(d)); });
    }
    w.onResume();
    if (was != null) was.onPause();
    trim();
  }

  // Only the last few folders' pages are kept; the oldest goes (its line to the PC with it).
  private static void trim() {
    java.util.Iterator<java.util.Map.Entry<String, WebView>> it = pages.entrySet().iterator();
    while (pages.size() > KEPT && it.hasNext()) {
      WebView w = it.next().getValue();
      if (w == web) continue;
      it.remove();
      if (!pages.containsValue(w)) end(w);
    }
  }

  private static void end(WebView w) {
    if (w.getParent() instanceof ViewGroup) ((ViewGroup) w.getParent()).removeView(w);
    w.loadUrl("about:blank");
    w.destroy();
  }

  // Every page but the one shown goes (another PC, or Back to the start page).
  private static void dropOthers() {
    for (WebView w : new java.util.ArrayList<>(pages.values())) if (w != web) end(w);
    pages.clear();
  }

  // One of the PC's own addresses (on this network, or through the tunnel).
  private static boolean ours(Uri u) {
    if (host == null) return false;
    SharedPreferences p = Line.prefs(host);
    for (String b : new String[] { p.getString("base", ""), p.getString("live", "") }) {
      if (b.isEmpty()) continue;
      Uri x = Uri.parse(b);
      if (u.toString().startsWith(x.getScheme() + "://" + x.getAuthority() + "/")) return true;
    }
    return false;
  }

  // The page in this window.
  private void show() {
    root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    setContentView(root);
    // Edge to edge (Android 15 does it anyway): the status and navigation bars and the keyboard are
    // kept clear by padding, so Chat's box stays above the keyboard.
    if (Build.VERSION.SDK_INT >= 30) {
      getWindow().setDecorFitsSystemWindows(false);
      root.setOnApplyWindowInsetsListener((v, in) -> {
        android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
        v.setPadding(i.left, i.top, i.right, i.bottom);
        return WindowInsets.CONSUMED;
      });
    }
    theme((getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES);
    if (web.getUrl() != null && !web.getUrl().startsWith("file:")) web.evaluateJavascript("document.documentElement.classList.contains('dark')", (d) -> theme("true".equals(d)));
  }

  // The window closed (swiped away, or Android took it back): the pages stay, connected, in the
  // app's context, until the service's Exit.
  @Override protected void onDestroy() {
    if (current == this) current = null;
    if (web != null && web.getParent() == root) root.removeView(web);
    if (host != null && host.getBaseContext() == this) host.setBaseContext(getApplicationContext());
    super.onDestroy();
  }

  // ChatService's Exit: the pages and their lines to the PC end, and the window goes.
  static void exit(Context c) {
    Line.stopTunnel();
    dropOthers();
    if (web != null) { end(web); web = null; }
    if (current != null) current.finishAndRemoveTask();
  }

  // A link or download for the phone's own browser.
  private static void outside(Uri u) {
    Context c = current != null ? current : host;
    if (c == null) return;
    Intent i = new Intent(Intent.ACTION_VIEW, u);
    if (current == null) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    try { c.startActivity(i); } catch (Exception e) { }
  }

  // The bars' colours follow Chat's light or dark (the page tells: Bridge.theme).
  private void theme(boolean dark) {
    if (root == null) return;
    root.setBackgroundColor(dark ? Color.rgb(0x19, 0x19, 0x19) : Color.WHITE);
    if (Build.VERSION.SDK_INT >= 30) {
      WindowInsetsController c = getWindow().getInsetsController();
      int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
      if (c != null) c.setSystemBarsAppearance(dark ? 0 : light, light);
    }
  }

  @Override protected void onActivityResult(int request, int result, Intent data) {
    if (request == PICK && picking != null) {
      // Several files come as a clip, which parseResult leaves out.
      ClipData clip = result == RESULT_OK && data != null ? data.getClipData() : null;
      if (clip != null && clip.getItemCount() > 0) {
        Uri[] uris = new Uri[clip.getItemCount()];
        for (int i = 0; i < uris.length; i++) uris[i] = clip.getItemAt(i).getUri();
        picking.onReceiveValue(uris);
      } else picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
      picking = null;
      return;
    }
    super.onActivityResult(request, result, data);
  }

  @Override protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    if (take(intent) && web != null) restart();
    else alerted(intent);
  }

  // workchat://connect?u=https://192.168.1.5:8871/chat-android/<key>/&f=<fingerprint>
  //   &d=http://192.168.1.5:8871/chat-android/<code>/ (the download page: the app's updates)
  //   [&n=<network>&s=<secret>&a=<the PC's address there>&p=<port>&peers=<node,node>]
  // (Before 2.6.40 only u, the download page's address, over plain http.)
  // A link pairs the app only once she says so (3.0): any page or app can send one, and the download
  // page that makes it is plain http, so someone else on the Wi-Fi could change it. The dialog shows
  // the PC's check code (its certificate's first 4 bytes), which Settings › Remote shows under the QR
  // code: a different one means another PC. The same PC again (its certificate) doesn't ask.
  private boolean take(Intent intent) {
    Uri u = intent == null ? null : intent.getData();
    if (u == null || !"workchat".equals(u.getScheme())) return false;
    intent.setData(null); // taken once: not again when the window comes back
    String base = u.getQueryParameter("u"), fp = u.getQueryParameter("f");
    if (base == null || !base.startsWith("http")) return false;
    String had = prefs.getString("fp", "");
    // The same PC: its fingerprint, or the start of it a pair code pins (Line.matches).
    if (!had.isEmpty() && fp != null && (Line.matches(had, fp) || Line.matches(fp, had))) return pair(u);
    String host = Uri.parse(base).getHost(), check = checkCode(fp);
    new android.app.AlertDialog.Builder(this)
        .setTitle(had.isEmpty() ? "Pair with this PC?" : "Pair with another PC?")
        .setMessage("Work Chat will use the PC at " + (host == null ? "this address" : host)
            + (had.isEmpty() ? "" : " instead of the one it uses now") + ".\n\nCheck code: " + (check.isEmpty() ? "none" : check)
            + "\n\nIt must match the check code under the QR code in Work Chat › Settings › Remote on your PC. If it doesn't, cancel.")
        .setPositiveButton("Pair", (d, w) -> { if (pair(u) && web != null) restart(); })
        .setNegativeButton("Cancel", null)
        .show();
    return false;
  }

  // The fingerprint's first 4 bytes, as Settings › Remote shows them (phone.cjs checkCode): "3FA2 91C0".
  static String checkCode(String fp) {
    try {
      byte[] b = android.util.Base64.decode(fp, android.util.Base64.URL_SAFE | android.util.Base64.NO_PADDING | android.util.Base64.NO_WRAP);
      if (b.length < 4) return "";
      return String.format("%02X%02X %02X%02X", b[0], b[1], b[2], b[3]);
    } catch (Exception e) { return ""; }
  }

  // The start page again, on the PC just paired with.
  private void restart() { dropOthers(); web.loadUrl("file:///android_asset/start.html"); }

  private boolean pair(Uri u) {
    String base = u.getQueryParameter("u"), fp = u.getQueryParameter("f");
    String dl = u.getQueryParameter("d");
    SharedPreferences.Editor e = prefs.edit().putString("base", base).putString("fp", fp == null ? "" : fp).remove("live")
        .putString("dl", dl != null && dl.startsWith("http://") ? dl : base.startsWith("http://") ? base : "");
    try {
      String n = u.getQueryParameter("n"), sec = u.getQueryParameter("s"), a = u.getQueryParameter("a"), port = u.getQueryParameter("p"), peers = u.getQueryParameter("peers");
      if (n != null && sec != null && a != null && port != null && peers != null) {
        org.json.JSONArray list = new org.json.JSONArray();
        for (String x : peers.split(",")) if (!x.isEmpty()) list.put(x);
        e.putString("net", new JSONObject().put("n", n).put("s", sec).put("a", a).put("p", Integer.parseInt(port)).put("peers", list).toString());
      } else e.remove("net");
    } catch (Exception x) { e.remove("net"); }
    e.apply();
    Line.stopTunnel();
    return true;
  }

  // An alert's notification tapped: Chat on that conversation (on the start page still: once Chat opens).
  private void alerted(Intent intent) {
    String open = intent == null ? null : intent.getStringExtra("open");
    if (open == null || web == null) return;
    intent.removeExtra("open");
    String at = web.getUrl();
    if (at == null || at.startsWith("file:")) prefs.edit().putString("open", open).apply();
    else web.evaluateJavascript("window.__phoneOpen && window.__phoneOpen(" + JSONObject.quote(open) + ")", null);
  }

  // Back closes what's open in Chat (a menu, a dialog, the sidebar); with nothing open the app goes
  // to the background, still connected, as a phone's apps do.
  @Override public void onBackPressed() {
    if (web == null) { super.onBackPressed(); return; }
    if (web.getUrl() != null && web.getUrl().startsWith("file:")) {
      if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
      return;
    }
    web.evaluateJavascript("!!(window.__phoneBack && window.__phoneBack())", (done) -> { if (!"true".equals(done)) moveTaskToBack(true); });
  }

  // window.WorkChat of one page (`self`).
  static class Bridge {
    private final WebView self;
    Bridge(WebView self) { this.self = self; }
    private SharedPreferences prefs() { return Line.prefs(host); }
    // This page is Chat for that folder (phone-bridge.js, once the PC answers): kept for it.
    @JavascriptInterface public void page(String folder) {
      self.post(() -> {
        pages.values().removeIf((w) -> w == self);
        pages.put(key(folder), self);
        trim();
      });
    }
    // Another folder of the sidebar (open: its conversation, as JSON, or ""): its page, kept from
    // before, shown at once; else a new page for it, loading url. The page asking stays as it is.
    @JavascriptInterface public void openFolder(String url, String folder, String open) {
      self.post(() -> {
        WebView w = pages.get(key(folder));
        if (w != null && w != self) {
          swap(w);
          if (open != null && !open.isEmpty()) w.evaluateJavascript("window.__phoneOpen && window.__phoneOpen(" + JSONObject.quote(open) + ")", null);
          return;
        }
        if (w == self) return;
        WebView n = make();
        n.loadUrl(url);
        swap(n);
      });
    }
    // The PC's address in use (on this network, or through the tunnel), else the one from its QR code.
    @JavascriptInterface public String base() { String l = prefs().getString("live", ""); return l.isEmpty() ? prefs().getString("base", "") : l; }
    @JavascriptInterface public boolean secure() { return !prefs().getString("fp", "").isEmpty(); }
    @JavascriptInterface public boolean far() { return !prefs().getString("net", "").isEmpty(); }
    // The PC's download page, for the app's updates (on the home network; before 2.6.43).
    @JavascriptInterface public String dl() { return prefs().getString("dl", ""); }
    // The PC's app of that version, over Chat's own line (pinned, through EasyTier too), then Android's installer.
    @JavascriptInterface public void update(String version) {
      if (version == null || !version.matches("[0-9]+[.][0-9]+[.][0-9]+")) return;
      String name = "Work-Chat-" + version + ".apk";
      Downloads.start(host.getApplicationContext(), base() + name, name, prefs().getString("fp", ""), true);
    }
    // Forget this PC.
    @JavascriptInterface public void forget() { self.post(MainActivity::dropOthers); prefs().edit().remove("base").remove("live").remove("fp").remove("net").remove("dl").remove("lan").apply(); Line.stopTunnel(); }
    // A pair code typed in (Pair): this PC, as the QR code would give it; "" when done, else why not.
    @JavascriptInterface public String pair(String code) {
      String why = Pair.apply(prefs(), code);
      if (why.isEmpty()) self.post(MainActivity::dropOthers);
      return why;
    }
    @JavascriptInterface public String version() { return BuildConfig.VERSION; }
    // Where the PC answers (Line.reach), told to the page as window.__reached(result or null).
    @JavascriptInterface public void reach() {
      new Thread(() -> {
        JSONObject r = Line.reach(host);
        if (r != null && r.has("base")) {
          prefs().edit().putString("live", r.optString("base")).apply();
          JSONObject h = r.optJSONObject("hello");
          if (h != null) Assets.forVersion(host.getApplicationContext(), h.optString("version", ""));
        }
        self.post(() -> self.evaluateJavascript("window.__reached && window.__reached(" + (r == null ? "null" : r.toString()) + ")", null));
      }).start();
    }
    // Back to the start page: to stay there (Back), or to find the PC again and go on (the line broke).
    // Back drops the other folders' pages too; a broken line, only this page's own place among them.
    @JavascriptInterface public void home() { self.post(() -> { if (self == web) dropOthers(); else pages.values().removeIf((w) -> w == self); self.loadUrl("file:///android_asset/start.html#stay"); }); }
    @JavascriptInterface public void again() { self.post(() -> { pages.values().removeIf((w) -> w == self); self.loadUrl("file:///android_asset/start.html"); }); }
    // The conversation a tapped notification asks for, once (start.html opens Chat on it).
    @JavascriptInterface public String takeOpen() { String o = prefs().getString("open", ""); prefs().edit().remove("open").apply(); return o; }
    // A file of the PC's, into the phone's Downloads.
    @JavascriptInterface public void download(String url, String name) { Downloads.start(host.getApplicationContext(), url, name, prefs().getString("fp", "")); }
    // Claude finished or asks, while she isn't looking here: a notification that opens the conversation,
    // and the chime and vibration as she set them (Alerts; sound: Chat's Sound setting). The
    // notification is silent: the app plays its own, at the volume she picked.
    @JavascriptInterface public void alert(String title, String text, String open, boolean ask, boolean sound) {
      Context c = host.getApplicationContext();
      post(c, title, text, open, ask);
      Alerts.ring(c, ask, sound);
    }
    // The page before 2.6.41: the same, with Chat's chime played by the page.
    @JavascriptInterface public void notify(String title, String text, String open, boolean ask) { post(host.getApplicationContext(), title, text, open, ask); }
    private void post(Context c, String title, String text, String open, boolean ask) {
      NotificationManager nm = c.getSystemService(NotificationManager.class);
      if (nm.getNotificationChannel(ALERTS) == null) {
        NotificationChannel ch = new NotificationChannel(ALERTS, "Claude's replies and questions", NotificationManager.IMPORTANCE_HIGH);
        ch.setSound(null, null);
        ch.enableVibration(false);
        nm.createNotificationChannel(ch);
      }
      if (nm.getNotificationChannel("alerts") != null) nm.deleteNotificationChannel("alerts"); // before 2.6.41: it had the phone's own sound
      int id = 1000 + (open == null ? 0 : open.hashCode() & 0xffff);
      Intent i = new Intent(c, MainActivity.class).putExtra("open", open).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
      nm.notify(id, new Notification.Builder(c, ALERTS).setSmallIcon(R.drawable.ic_stat_work)
          .setContentTitle(title).setContentText(text).setAutoCancel(true).setCategory(Notification.CATEGORY_MESSAGE)
          .setContentIntent(PendingIntent.getActivity(c, id, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT)).build());
    }
    // Settings › Phone: the chime's volume (media or alarm) and when to vibrate, as JSON; and a try.
    @JavascriptInterface public String alertSettings() { return Alerts.settings(host.getApplicationContext()); }
    @JavascriptInterface public void setAlertSettings(String json) { Alerts.set(host.getApplicationContext(), json); }
    @JavascriptInterface public void tryAlert(boolean ask, boolean sound) { Alerts.ring(host.getApplicationContext(), ask, sound); }
    // Copy and paste with the phone's clipboard (a WebView's own refuses to write: phone-bridge.js).
    @JavascriptInterface public boolean copy(String text) {
      try {
        android.content.ClipboardManager cm = host.getApplicationContext().getSystemService(android.content.ClipboardManager.class);
        cm.setPrimaryClip(ClipData.newPlainText("Work Chat", text == null ? "" : text));
        return true;
      } catch (Exception e) { return false; }
    }
    @JavascriptInterface public String paste() {
      try {
        android.content.ClipboardManager cm = host.getApplicationContext().getSystemService(android.content.ClipboardManager.class);
        ClipData clip = cm.getPrimaryClip();
        if (clip == null || clip.getItemCount() == 0) return "";
        CharSequence t = clip.getItemAt(0).coerceToText(host.getApplicationContext());
        return t == null ? "" : t.toString();
      } catch (Exception e) { return ""; }
    }
    // Seen here: its notification goes.
    @JavascriptInterface public void seen(String open) {
      host.getApplicationContext().getSystemService(NotificationManager.class).cancel(1000 + (open == null ? 0 : open.hashCode() & 0xffff));
    }
    // A link out of Chat, in the phone's browser.
    @JavascriptInterface public void open(String url) {
      self.post(() -> outside(Uri.parse(url)));
    }
    @JavascriptInterface public void theme(boolean dark) { self.post(() -> { if (self == web && current != null) current.theme(dark); }); }
  }
}
