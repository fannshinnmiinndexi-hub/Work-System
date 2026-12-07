package work.chat.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

import org.json.JSONObject;

// Claude's replies and questions on the phone: Work's chime (work/src/chat/chime.js, the same two
// notes) and a vibration, played by the app itself, so she chooses how (her ask, 2026-12-07):
//   stream: "media" or "alarm", the volume the chime plays at;
//   vibrate: "off", "silent" (when that volume is 0, or Chat's Sound is off) or "always".
// Kept in the app (prefs), so they hold with the window closed. The notification itself is silent
// (MainActivity.Bridge.alert), so nothing plays twice.
final class Alerts {
  static final String[] STREAMS = { "media", "alarm" };
  static final String[] VIBRATE = { "off", "silent", "always" };

  private static SharedPreferences prefs(Context c) { return Line.prefs(c); }
  static String stream(Context c) { String s = prefs(c).getString("alertStream", "media"); return "alarm".equals(s) ? "alarm" : "media"; }
  static String vibrate(Context c) { String v = prefs(c).getString("alertVibrate", "silent"); return "off".equals(v) || "always".equals(v) ? v : "silent"; }

  static String settings(Context c) {
    try { return new JSONObject().put("stream", stream(c)).put("vibrate", vibrate(c)).toString(); } catch (Exception e) { return "{}"; }
  }

  static void set(Context c, String json) {
    try {
      JSONObject j = new JSONObject(json);
      SharedPreferences.Editor e = prefs(c).edit();
      String s = j.optString("stream", ""), v = j.optString("vibrate", "");
      for (String x : STREAMS) if (x.equals(s)) e.putString("alertStream", s);
      for (String x : VIBRATE) if (x.equals(v)) e.putString("alertVibrate", v);
      e.apply();
    } catch (Exception e) { }
  }

  // The chime (if sound is on and its volume isn't 0), and the vibration by the setting.
  static void ring(Context c, boolean ask, boolean sound) {
    AudioManager am = c.getSystemService(AudioManager.class);
    boolean alarm = "alarm".equals(stream(c));
    int volume = am == null ? 1 : am.getStreamVolume(alarm ? AudioManager.STREAM_ALARM : AudioManager.STREAM_MUSIC);
    boolean heard = sound && volume > 0;
    if (heard) chime(alarm, ask);
    String v = vibrate(c);
    if ("always".equals(v) || ("silent".equals(v) && !heard)) buzz(c, ask);
  }

  // Two soft notes, falling for a reply and rising for a question, as chime.js plays them on the PC.
  private static void chime(boolean alarm, boolean rising) {
    new Thread(() -> {
      try {
        final int rate = 44100;
        final double len = 0.66;
        short[] pcm = new short[(int) (rate * len)];
        double[] freqs = rising ? new double[] { 660, 880 } : new double[] { 880, 660 };
        for (int n = 0; n < 2; n++) {
          double start = n * 0.14;
          for (int i = 0; i < (int) (rate * 0.5); i++) {
            double t = i / (double) rate;
            // Up in 20 ms, then down to nothing by 450 ms (chime.js's envelope).
            double g = t < 0.02 ? t / 0.02 : Math.pow(0.0001 / 1.0, (t - 0.02) / 0.43);
            if (t > 0.45) g = 0;
            int at = (int) ((start + t) * rate);
            if (at >= pcm.length) break;
            double s = pcm[at] + 0.3 * 32767 * g * Math.sin(2 * Math.PI * freqs[n] * t);
            pcm[at] = (short) Math.max(-32768, Math.min(32767, s));
          }
        }
        AudioAttributes attrs = new AudioAttributes.Builder()
            .setUsage(alarm ? AudioAttributes.USAGE_ALARM : AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        AudioTrack track = new AudioTrack.Builder().setAudioAttributes(attrs)
            .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(pcm.length * 2).build();
        track.write(pcm, 0, pcm.length);
        track.play();
        new Handler(Looper.getMainLooper()).postDelayed(() -> { try { track.stop(); } catch (Exception e) { } track.release(); }, (long) (len * 1000) + 300);
      } catch (Exception e) { }
    }).start();
  }

  // Two short buzzes for a reply, two longer ones for a question. As an alarm's, so the phone's
  // silent mode doesn't swallow what she asked for.
  @SuppressWarnings("deprecation")
  private static void buzz(Context c, boolean ask) {
    try {
      Vibrator vib = c.getSystemService(Vibrator.class);
      if (vib == null || !vib.hasVibrator()) return;
      long[] pattern = ask ? new long[] { 0, 260, 120, 260 } : new long[] { 0, 140, 100, 140 };
      AudioAttributes attrs = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build();
      vib.vibrate(VibrationEffect.createWaveform(pattern, -1), attrs);
    } catch (Exception e) { }
  }
}
