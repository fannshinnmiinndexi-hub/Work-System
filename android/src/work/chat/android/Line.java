package work.chat.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.http.SslCertificate;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.List;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

// The line to the PC (work/electron/phone.cjs). Its address and the fingerprint of its certificate come
// from the PC's QR code (workchat://connect), never over the network: the app trusts that PC's
// certificate alone, so no one else on the network can read or change what goes between them.
// On another network (away from home, mobile data) the PC is reached through EasyTier
// (https://github.com/EasyTier/EasyTier, LGPL-3.0, run unmodified as a separate program): its
// easytier-core, shipped in the app, joins the PC's own Work Chat Android network with no VPN or adapter
// (no-TUN), and forwards a port on this phone's 127.0.0.1 to the PC (work/electron/phone-network.cjs).
// Either way the page loads from https://127.0.0.1:18870/, a relay here to the way that works: one
// address for the page wherever the phone is, so what it keeps (its place) stays with it.
final class Line {
  static final int LOCAL = 18870;   // the page's address: the relay
  static final int FORWARD = 18871; // this phone's end of the tunnel
  // Public STUN servers (EasyTier asks some of these by default), reachable from China.
  private static final String[] STUN = { "stun.miwifi.com", "stun.chat.bilibili.com", "stun.hot-chilli.net", "stun.225284.xyz" };
  private static Process tunnel;
  private static String tunnelKey = "";
  private static ServerSocket relay;
  private static volatile String routeHost = "";
  private static volatile int routePort;
  // This thread's last hello met another certificate than the pinned one (several addresses are asked at once).
  private static final ThreadLocal<Boolean> mismatch = ThreadLocal.withInitial(() -> false);
  // This thread's last hello reached the PC (its certificate) but not with this key: its pair code changed.
  private static final ThreadLocal<Boolean> stale = ThreadLocal.withInitial(() -> false);
  private static final StringBuilder tail = new StringBuilder(); // EasyTier's last words (and in logcat, tag WorkChat)

  private static void say(String line) {
    Log.i("WorkChat", line);
    synchronized (tail) { tail.append(line).append('\n'); if (tail.length() > 3000) tail.delete(0, tail.length() - 3000); }
  }
  static String tunnelLog() { synchronized (tail) { return tail.toString(); } }

  static SharedPreferences prefs(Context c) { return c.getSharedPreferences("work-chat", Context.MODE_PRIVATE); }

  // SHA-256 of a certificate, as the PC writes it: base64url, no padding.
  static String sha(byte[] der) {
    try { return Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(der), Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP); }
    catch (Exception e) { return ""; }
  }

  // Is this the PC's certificate? fp: its whole SHA-256 (from the QR code) or, from a pair code, its
  // first 12 bytes (16 characters), as WorkChat's pair code carries.
  static boolean matches(String fp, String sha) { return fp != null && fp.length() >= 16 && sha != null && sha.startsWith(fp); }

  // The WebView's certificate: the PC's own, or refused.
  static boolean pinned(SslCertificate c, String fp) {
    if (c == null || fp == null || fp.isEmpty()) return false;
    try {
      byte[] der;
      if (Build.VERSION.SDK_INT >= 29) { X509Certificate x = c.getX509Certificate(); der = x == null ? null : x.getEncoded(); }
      else { Bundle b = SslCertificate.saveState(c); der = b == null ? null : b.getByteArray("x509-certificate"); }
      return der != null && matches(fp, sha(der));
    } catch (Exception e) { return false; }
  }

  static SSLSocketFactory factory(final String fp) throws Exception {
    TrustManager tm = new X509TrustManager() {
      public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException { throw new CertificateException(); }
      public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
        if (chain == null || chain.length == 0 || !matches(fp, sha(chain[0].getEncoded()))) { mismatch.set(true); throw new CertificateException("Not this PC's certificate."); }
      }
      public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    };
    SSLContext ctx = SSLContext.getInstance("TLS");
    ctx.init(null, new TrustManager[] { tm }, new SecureRandom());
    return ctx.getSocketFactory();
  }

  // A connection to the PC: over https, to its certificate only (its name doesn't matter: the pin does).
  static HttpURLConnection open(String url, String fp, int timeout) throws Exception {
    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
    if (c instanceof HttpsURLConnection) {
      if (fp == null || fp.isEmpty()) throw new Exception("No certificate to trust.");
      ((HttpsURLConnection) c).setSSLSocketFactory(factory(fp));
      ((HttpsURLConnection) c).setHostnameVerifier((host, session) -> true);
    }
    c.setConnectTimeout(timeout);
    c.setReadTimeout(timeout);
    c.setUseCaches(false);
    return c;
  }

  // The PC's hello at that address, or null.
  static JSONObject hello(String base, String fp, int timeout) {
    HttpURLConnection c = null;
    try {
      c = open(base + "hello", fp, timeout);
      int code = c.getResponseCode();
      // The PC itself (its certificate) but not this key: its pair code changed (Work Chat Android turned
      // off and on, or Work updated to 2.6.44, whose key comes from the pair code).
      if (code == 404) stale.set(true);
      if (code != 200) return null;
      try (InputStream in = c.getInputStream()) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        for (int n; (n = in.read(buf)) > 0 && out.size() < 65536; ) out.write(buf, 0, n);
        JSONObject j = new JSONObject(out.toString("UTF-8"));
        return "work-chat".equals(j.optString("app")) ? j : null;
      }
    } catch (Exception e) { return null; }
    finally { if (c != null) c.disconnect(); }
  }

  // The same address through the tunnel: this phone's end of it.
  static String through(String base) {
    try { URL u = new URL(base); return u.getProtocol() + "://127.0.0.1:" + FORWARD + u.getFile(); } catch (Exception e) { return ""; }
  }

  // EasyTier, joined to the PC's network (net: { n: name, s: secret, a: the PC's address there,
  // p: its port, peers: [nodes] }). Started once; the same network keeps it.
  static synchronized boolean startTunnel(Context c, JSONObject net) {
    if (net == null) return false;
    String key = net.toString();
    if (tunnel != null && tunnel.isAlive() && key.equals(tunnelKey)) return true;
    stopTunnel();
    try {
      File core = new File(c.getApplicationInfo().nativeLibraryDir, "libeasytier.so");
      if (!core.exists()) return false;
      String name = net.getString("n"), addr = net.getString("a");
      int port = net.getInt("p");
      SharedPreferences p = prefs(c);
      String mine = p.getString("tunnelAddress", "");
      if (mine.isEmpty()) { SecureRandom r = new SecureRandom(); mine = "10.148." + (1 + r.nextInt(254)) + "." + (1 + r.nextInt(254)); p.edit().putString("tunnelAddress", mine).apply(); }
      List<String> args = new ArrayList<>();
      String[] fixed = { core.getAbsolutePath(), "--no-tun", "--network-name", name, "--ipv4", mine + "/16", "--hostname", "work-chat-phone",
          "--no-listener", "--tcp-whitelist", "0", "--udp-whitelist", "0", "--relay-network-whitelist", name,
          "--rpc-portal", "127.0.0.1:" + (FORWARD + 1), "--rpc-portal-whitelist", "127.0.0.1/32", "--console-log-level", "warn",
          "--port-forward", "tcp://127.0.0.1:" + FORWARD + "/" + addr + ":" + port };
      for (String s : fixed) args.add(s);
      // easytier-core can't look names up on Android (no /etc/resolv.conf): the phone does it, for
      // the nodes and for the STUN servers that find this phone's public address (for a direct link).
      StringBuilder stun = new StringBuilder();
      for (String h : STUN) {
        try {
          for (InetAddress x : InetAddress.getAllByName(h)) if (x instanceof java.net.Inet4Address) { stun.append(stun.length() > 0 ? "," : "").append(x.getHostAddress()).append(":3478"); break; }
        } catch (Exception e) { }
      }
      if (stun.length() > 0) { args.add("--stun-servers"); args.add(stun.toString()); }
      JSONArray peers = net.optJSONArray("peers");
      for (int i = 0; peers != null && i < peers.length(); i++) {
        String node = peers.getString(i);
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("^([a-z]+)://([^:/]+)(:\\d+)?/?$").matcher(node);
        if (!m.find()) continue;
        try {
          InetAddress[] all = InetAddress.getAllByName(m.group(2));
          InetAddress pick = all[0];
          for (InetAddress x : all) if (x instanceof java.net.Inet4Address) { pick = x; break; }
          String ip = pick.getHostAddress();
          if (pick instanceof java.net.Inet6Address) ip = "[" + ip.replaceAll("%.*$", "") + "]";
          args.add("--peers"); args.add(m.group(1) + "://" + ip + (m.group(3) == null ? "" : m.group(3)));
        } catch (Exception e) { say("No address for " + m.group(2)); }
      }
      ProcessBuilder b = new ProcessBuilder(args).directory(c.getFilesDir()).redirectErrorStream(true);
      b.environment().put("ET_NETWORK_SECRET", net.getString("s"));
      b.environment().put("HOME", c.getFilesDir().getAbsolutePath());
      say("EasyTier starting for " + name);
      tunnel = b.start();
      final Process mineP = tunnel;
      new Thread(() -> { // its output, kept
        try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(mineP.getInputStream()))) {
          for (String line; (line = r.readLine()) != null; ) say(line.replace(net.optString("s", "\u0000"), "…"));
          say("EasyTier ended (" + mineP.waitFor() + ")");
        } catch (Exception e) { say("EasyTier: " + e); }
      }).start();
      tunnelKey = key;
      return true;
    } catch (Exception e) { say("EasyTier could not start: " + e); tunnel = null; return false; }
  }

  static synchronized boolean tunnelUp() { return tunnel != null && tunnel.isAlive(); }

  static synchronized void stopTunnel() {
    if (tunnel != null) { tunnel.destroy(); tunnel = null; }
    tunnelKey = "";
  }

  // The relay on 127.0.0.1:LOCAL: each connection goes on to the route reach() found.
  private static synchronized boolean relayUp() {
    if (relay != null && !relay.isClosed()) return true;
    try {
      ServerSocket s = new ServerSocket();
      s.setReuseAddress(true);
      s.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), LOCAL));
      relay = s;
      new Thread(() -> {
        while (!s.isClosed()) {
          try { Socket a = s.accept(); new Thread(() -> pass(a)).start(); } catch (Exception e) { }
        }
      }).start();
      return true;
    } catch (Exception e) { return false; }
  }

  private static void pass(Socket a) {
    Socket b = new Socket();
    try {
      b.connect(new InetSocketAddress(routeHost, routePort), 8000);
      a.setTcpNoDelay(true); b.setTcpNoDelay(true);
      Thread up = new Thread(() -> copy(a, b));
      up.start();
      copy(b, a);
      up.join();
    } catch (Exception e) { }
    finally { try { a.close(); } catch (Exception e) { } try { b.close(); } catch (Exception e) { } }
  }

  private static void copy(Socket from, Socket to) {
    try (InputStream in = from.getInputStream()) {
      OutputStream out = to.getOutputStream();
      byte[] buf = new byte[32768];
      for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
    } catch (Exception e) { }
    try { to.shutdownOutput(); } catch (Exception e) { }
  }

  // The page's address for that route: the relay's, or (no relay) the route's own.
  private static String routed(String base, String host, int port, String direct) {
    routeHost = host; routePort = port;
    if (!relayUp()) return direct;
    try { URL u = new URL(base); return "https://127.0.0.1:" + LOCAL + u.getFile(); } catch (Exception e) { return direct; }
  }

  // The PC's home addresses, told by its hello (2.6.44), kept as Chat's addresses on each: a phone
  // paired by the code (through the tunnel) tries them first next time; and its network's nodes.
  private static void learn(SharedPreferences p, String base, JSONObject h) {
    try {
      JSONArray lan = h.optJSONArray("lan");
      int port = h.optInt("port", 0);
      SharedPreferences.Editor e = p.edit();
      if (lan != null && port > 0) {
        String path = new URL(base).getFile();
        JSONArray out = new JSONArray();
        for (int i = 0; i < lan.length() && i < 6; i++) {
          String ip = lan.optString(i, "");
          if (ip.matches("\\d{1,3}(\\.\\d{1,3}){3}")) out.put("https://" + ip + ":" + port + path);
        }
        e.putString("lan", out.toString());
      }
      JSONArray peers = h.optJSONArray("peers");
      String net = p.getString("net", "");
      if (peers != null && peers.length() > 0 && !net.isEmpty()) {
        JSONObject n = new JSONObject(net);
        if (!peers.toString().equals(String.valueOf(n.optJSONArray("peers")))) e.putString("net", n.put("peers", peers).toString());
      }
      e.apply();
    } catch (Exception x) { }
  }

  // The first of these addresses to answer as the PC (asked at once, each for up to `ms`): [address, hello], or null.
  private static Object[] first(List<String> bases, String fp, int ms) {
    if (bases.isEmpty()) return null;
    final Object[][] won = { null };
    final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
    final java.util.concurrent.atomic.AtomicInteger left = new java.util.concurrent.atomic.AtomicInteger(bases.size());
    for (String b : bases) {
      new Thread(() -> {
        JSONObject h = hello(b, fp, ms);
        synchronized (won) { if (h != null && won[0] == null) won[0] = new Object[] { b, h }; }
        if (h != null || left.decrementAndGet() == 0) done.countDown();
      }).start();
    }
    try { done.await(ms + 1000, java.util.concurrent.TimeUnit.MILLISECONDS); } catch (InterruptedException e) { }
    synchronized (won) { return won[0]; }
  }

  // Where the PC answers: on this network first (the address from the QR code, and those the PC told
  // before); else, with its network known, through the tunnel (up to 30 s while EasyTier finds it).
  // { base: the page's, via: "home" | "tunnel", hello }, or { fail: "certificate" (another PC answered)
  // | "tunnel" (EasyTier stopped, with its log) | "away" }. An address without a certificate (an app
  // set up before 2.6.40) is only asked for its hello. A pair code's address (the PC's in its network)
  // is reached only through the tunnel.
  static JSONObject reach(Context c) {
    SharedPreferences p = prefs(c);
    String base = p.getString("base", ""), fp = p.getString("fp", "");
    if (base.isEmpty()) return null;
    try {
      boolean secure = base.startsWith("https:") && !fp.isEmpty();
      boolean paired = new URL(base).getHost().equals(Pair.ADDRESS);
      JSONObject h = null;
      String home = base;
      if (!paired) {
        mismatch.set(false); stale.set(false);
        h = hello(base, fp, 3500);
        if (h == null && mismatch.get()) return new JSONObject().put("fail", "certificate");
        if (h == null && stale.get()) return new JSONObject().put("fail", "stale");
      }
      if (h == null && secure) {
        List<String> others = new ArrayList<>();
        try { JSONArray lan = new JSONArray(p.getString("lan", "[]")); for (int i = 0; i < lan.length(); i++) if (!lan.getString(i).equals(base)) others.add(lan.getString(i)); } catch (Exception e) { }
        Object[] got = first(others, fp, 2500);
        if (got != null) { home = (String) got[0]; h = (JSONObject) got[1]; }
      }
      if (h != null) {
        stopTunnel();
        if (secure) learn(p, home, h);
        URL u = new URL(home);
        String page = secure ? routed(home, u.getHost(), u.getPort() < 0 ? 443 : u.getPort(), home) : home;
        return new JSONObject().put("base", page).put("via", "home").put("hello", h);
      }
      String net = p.getString("net", "");
      if (net.isEmpty() || !secure) return new JSONObject().put("fail", "away");
      if (!startTunnel(c, new JSONObject(net))) return new JSONObject().put("fail", "tunnel").put("log", tunnelLog());
      String far = through(base);
      for (long end = System.currentTimeMillis() + 30000; System.currentTimeMillis() < end && tunnelUp(); ) {
        mismatch.set(false); stale.set(false);
        h = hello(far, fp, 3000);
        if (h == null && stale.get()) return new JSONObject().put("fail", "stale");
        if (h != null) {
          learn(p, base, h);
          // The PC's home addresses, just told: on its Wi-Fi the phone goes straight there, not on
          // through the tunnel (a phone paired by the code came in through it, and stayed on it for
          // the whole session, through EasyTier's relay when no direct link was found).
          List<String> lan = new ArrayList<>();
          try { JSONArray a = new JSONArray(p.getString("lan", "[]")); for (int i = 0; i < a.length(); i++) lan.add(a.getString(i)); } catch (Exception e) { }
          Object[] got = first(lan, fp, 1500);
          if (got != null) {
            stopTunnel();
            String at = (String) got[0];
            URL u = new URL(at);
            return new JSONObject().put("base", routed(at, u.getHost(), u.getPort() < 0 ? 443 : u.getPort(), at)).put("via", "home").put("hello", got[1]);
          }
          return new JSONObject().put("base", routed(base, "127.0.0.1", FORWARD, far)).put("via", "tunnel").put("hello", h);
        }
        if (mismatch.get()) return new JSONObject().put("fail", "certificate");
        Thread.sleep(800);
      }
      return new JSONObject().put("fail", tunnelUp() ? "away" : "tunnel").put("log", tunnelLog());
    } catch (Exception e) { return null; }
  }
}
