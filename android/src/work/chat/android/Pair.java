package work.chat.android;

import android.content.SharedPreferences;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

// The pair code from the PC's Settings › Remote (work/electron/phone-pair.cjs), typed instead of
// scanning the QR code: WC-XXXX-…, Crockford base32 of a seed (10 bytes), the first 12 bytes of the
// PC's certificate's SHA-256, and its port less 8871. From the seed come, as on the PC, the key in
// Chat's addresses and the PC's own EasyTier network, so the app reaches the PC from anywhere; the
// home Wi-Fi's address it learns once there (Line.reach). An account still has to sign in.
final class Pair {
  private static final String ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  static final String ADDRESS = "10.148.0.1"; // the PC in its network (phone-network.cjs)
  // The PC's default nodes (remote-network.cjs DEFAULT_NODES); the PC's own list comes with its hello.
  static final String[] NODES = { "tcp://easytier.weiai.org.cn:11010", "tcp://183.230.36.171:11010" };

  private static byte[] unbase32(String text) {
    String clean = text.toUpperCase(java.util.Locale.ROOT).replaceAll("[\\s-]", "").replace('O', '0').replace('I', '1').replace('L', '1');
    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
    int bits = 0, value = 0;
    for (int i = 0; i < clean.length(); i++) {
      int v = ALPHABET.indexOf(clean.charAt(i));
      if (v < 0) return null;
      value = ((value << 5) | v) & 0xffff; bits += 5;
      if (bits >= 8) { out.write((value >>> (bits - 8)) & 255); bits -= 8; }
    }
    return out.toByteArray();
  }

  private static byte[] mac(byte[] seed, String what) throws Exception {
    Mac m = Mac.getInstance("HmacSHA256");
    m.init(new SecretKeySpec(seed, "HmacSHA256"));
    return m.doFinal(("work-chat " + what).getBytes("UTF-8"));
  }

  private static String hex(byte[] b) {
    StringBuilder s = new StringBuilder();
    for (byte x : b) s.append(String.format("%02x", x & 255));
    return s.toString();
  }

  private static String b64(byte[] b) { return Base64.encodeToString(b, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP); }

  // The code into the app's settings (as a QR code's link would put them): "" when done, else why not.
  static String apply(SharedPreferences prefs, String code) {
    try {
      String t = code == null ? "" : code.trim();
      if (!t.toUpperCase(java.util.Locale.ROOT).startsWith("WC")) return "That isn’t a pair code. It starts with WC-.";
      byte[] b = unbase32(t.substring(2));
      if (b == null || b.length != 23) return "That pair code isn’t whole. Check it against the PC’s Settings › Remote.";
      byte[] seed = java.util.Arrays.copyOfRange(b, 0, 10), fp = java.util.Arrays.copyOfRange(b, 10, 22);
      int port = 8871 + (b[22] & 255);
      String key = hex(mac(seed, "key")).substring(0, 32);
      String name = "wchat-" + hex(mac(seed, "network")).substring(0, 10);
      String secret = b64(mac(seed, "secret")).substring(0, 24);
      JSONArray peers = new JSONArray();
      for (String n : NODES) peers.put(n);
      JSONObject net = new JSONObject().put("n", name).put("s", secret).put("a", ADDRESS).put("p", port).put("peers", peers);
      prefs.edit().putString("base", "https://" + ADDRESS + ":" + port + "/chat-android/" + key + "/").putString("fp", b64(fp))
          .putString("net", net.toString()).remove("live").remove("dl").remove("lan").apply();
      Line.stopTunnel();
      return "";
    } catch (Exception e) { return "That pair code didn’t work: " + e.getMessage(); }
  }
}
