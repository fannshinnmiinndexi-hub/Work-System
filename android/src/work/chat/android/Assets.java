package work.chat.android;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

// Work's own files for the page (…/app/assets/<name>, names that change with what's in them), kept on
// the phone. A WebView keeps nothing from a site whose certificate it was told to accept, as the PC's
// own is (MainActivity onReceivedSslError), so every start of the page, and every switch to another
// folder, downloaded all of Work again (her report, 2026-12-07: switching took minutes away from home).
// Now each comes once, over the pinned line (Line.open), and from the phone after that.
final class Assets {
  private static final Pattern PATH = Pattern.compile("^/chat-android/[0-9a-f]{32}/app/assets/([A-Za-z0-9._-]{1,120})$");
  private static final Map<String, String> TYPES = new HashMap<>();
  static {
    TYPES.put("js", "text/javascript"); TYPES.put("mjs", "text/javascript"); TYPES.put("css", "text/css");
    TYPES.put("json", "application/json"); TYPES.put("svg", "image/svg+xml"); TYPES.put("png", "image/png");
    TYPES.put("woff2", "font/woff2"); TYPES.put("woff", "font/woff"); TYPES.put("ttf", "font/ttf");
    TYPES.put("wasm", "application/wasm"); TYPES.put("ico", "image/x-icon"); TYPES.put("aff", "text/plain"); TYPES.put("dic", "text/plain");
  }

  static File dir(Context c) { return new File(c.getCacheDir(), "work-assets"); }

  // Another Work on the PC: its files are others, so the old ones go.
  static void forVersion(Context c, String version) {
    if (version == null || version.isEmpty()) return;
    android.content.SharedPreferences p = Line.prefs(c);
    if (version.equals(p.getString("assetsVersion", ""))) return;
    File[] old = dir(c).listFiles();
    if (old != null) for (File f : old) f.delete();
    p.edit().putString("assetsVersion", version).apply();
  }

  // The file from the phone, fetched first if it isn't here yet; null for anything else (the WebView
  // then asks the PC itself).
  static WebResourceResponse serve(Context c, WebResourceRequest req, String fp) {
    if (!"GET".equalsIgnoreCase(req.getMethod())) return null;
    Uri u = req.getUrl();
    if (!"https".equals(u.getScheme()) || fp == null || fp.isEmpty() || u.getPath() == null) return null;
    java.util.regex.Matcher m = PATH.matcher(u.getPath());
    if (!m.matches()) return null;
    String name = m.group(1);
    if (name.startsWith(".")) return null;
    String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase();
    String type = TYPES.get(ext);
    if (type == null) return null;
    File d = dir(c), f = new File(d, name);
    try {
      if (!f.isFile()) {
        d.mkdirs();
        File part = new File(d, name + ".part-" + Thread.currentThread().getId());
        HttpURLConnection conn = null;
        try {
          conn = Line.open(u.toString(), fp, 30000);
          if (conn.getResponseCode() != 200) return null;
          try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
          }
          if (!part.renameTo(f) && !f.isFile()) return null;
        } finally {
          if (conn != null) conn.disconnect();
          part.delete();
        }
      }
      Map<String, String> headers = new HashMap<>();
      headers.put("Cache-Control", "max-age=31536000, immutable");
      headers.put("Access-Control-Allow-Origin", u.getScheme() + "://" + u.getAuthority());
      boolean text = type.startsWith("text/") || ext.equals("json") || ext.equals("svg");
      return new WebResourceResponse(type, text ? "utf-8" : null, 200, "OK", headers, new FileInputStream(f));
    } catch (Exception e) { return null; }
  }
}
