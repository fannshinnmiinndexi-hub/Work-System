package work.chat.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;

// Files from the PC (Files' Download to the phone), into the phone's Downloads, over the same pinned
// line as the page (Line.open): a browser or Android's download manager wouldn't trust the PC's own
// certificate. A notification shows each one going, then opens it.
final class Downloads {
  private static final String CHANNEL = "files";
  private static int seq = 100;

  static void start(Context app, String url, String name, String fp) { start(app, url, name, fp, false); }

  // install: the app's own update (MainActivity.Bridge.update): once in, Android's installer opens.
  static void start(Context app, String url, String name, String fp, boolean install) {
    final int id = ++seq;
    final String file = name == null || name.trim().isEmpty() ? "download" : name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
    NotificationManager nm = app.getSystemService(NotificationManager.class);
    if (nm.getNotificationChannel(CHANNEL) == null) nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Files from the PC", NotificationManager.IMPORTANCE_LOW));
    nm.notify(id, new Notification.Builder(app, CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download)
        .setContentTitle(file).setContentText("Downloading from the PC…").setProgress(0, 0, true).setOngoing(true).build());
    new Thread(() -> {
      Uri done = null;
      String error = null;
      HttpURLConnection c = null;
      try {
        c = Line.open(url, fp, 20000);
        if (c.getResponseCode() != 200) throw new Exception("The PC answered " + c.getResponseCode() + ".");
        long size = c.getContentLengthLong();
        String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.encode(file));
        String mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
        OutputStream out;
        Uri item = null;
        File plain = null;
        if (Build.VERSION.SDK_INT >= 29) {
          ContentValues v = new ContentValues();
          v.put(MediaStore.Downloads.DISPLAY_NAME, file);
          v.put(MediaStore.Downloads.MIME_TYPE, mime == null ? "application/octet-stream" : mime);
          v.put(MediaStore.Downloads.IS_PENDING, 1);
          item = app.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
          if (item == null) throw new Exception("No room in Downloads.");
          out = app.getContentResolver().openOutputStream(item);
        } else {
          plain = new File(app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), file);
          out = new FileOutputStream(plain);
        }
        long got = 0, shown = 0;
        try (InputStream in = c.getInputStream(); OutputStream o = out) {
          byte[] buf = new byte[65536];
          for (int n; (n = in.read(buf)) > 0; ) {
            o.write(buf, 0, n);
            got += n;
            if (size > 0 && System.currentTimeMillis() - shown > 700) {
              shown = System.currentTimeMillis();
              nm.notify(id, new Notification.Builder(app, CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle(file)
                  .setContentText("Downloading from the PC…").setProgress(100, (int) (got * 100 / size), false).setOngoing(true).build());
            }
          }
        }
        if (size >= 0 && got != size) throw new Exception("The download broke off.");
        if (item != null) {
          ContentValues v = new ContentValues();
          v.put(MediaStore.Downloads.IS_PENDING, 0);
          app.getContentResolver().update(item, v, null, null);
          done = item;
        } else done = Files.uriFor(plain); // a content:// link (Files.java): a file:// one would end the app
      } catch (Exception e) { error = e.getMessage() == null ? "The download failed." : e.getMessage(); }
      finally { if (c != null) c.disconnect(); }
      Notification.Builder n = new Notification.Builder(app, CHANNEL).setAutoCancel(true).setContentTitle(file);
      if (done != null && install) {
        Intent inst = new Intent(Intent.ACTION_VIEW).setDataAndType(done, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        n.setSmallIcon(android.R.drawable.stat_sys_download_done).setContentText("Tap to install.")
            .setContentIntent(PendingIntent.getActivity(app, id, inst, PendingIntent.FLAG_IMMUTABLE));
        try { app.startActivity(inst); } catch (Exception e) { } // the notification stays, should Android not open it now
      } else if (done != null) {
        Intent view = new Intent(Intent.ACTION_VIEW).setData(done).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        n.setSmallIcon(android.R.drawable.stat_sys_download_done).setContentText("In Downloads. Tap to open.")
            .setContentIntent(PendingIntent.getActivity(app, id, Intent.createChooser(view, file).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE));
      } else n.setSmallIcon(android.R.drawable.stat_notify_error).setContentText(error);
      nm.notify(id, n.build());
    }).start();
  }
}
