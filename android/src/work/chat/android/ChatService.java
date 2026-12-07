package work.chat.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

// Keeps Work Chat's line to the PC open with the window closed (her ask, 2026-12-06: "the phone only
// exit when I close the background process, not by closing the window"). While it runs, the app's
// process stays, and with it the page and its WebSocket (MainActivity keeps the WebView). Its
// notification's Exit ends it all; so does Stop in Android's list of active apps.
public class ChatService extends Service {
  static final String EXIT = "work.chat.android.EXIT";
  private static final String CHANNEL = "line";

  @Override public int onStartCommand(Intent intent, int flags, int id) {
    if (intent != null && EXIT.equals(intent.getAction())) {
      MainActivity.exit(this);
      stopForeground(STOP_FOREGROUND_REMOVE);
      stopSelf();
      return START_NOT_STICKY;
    }
    NotificationManager nm = getSystemService(NotificationManager.class);
    if (nm.getNotificationChannel(CHANNEL) == null) {
      NotificationChannel ch = new NotificationChannel(CHANNEL, "Connection to the PC", NotificationManager.IMPORTANCE_LOW);
      ch.setShowBadge(false);
      nm.createNotificationChannel(ch);
    }
    int im = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
    PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), im);
    PendingIntent exit = PendingIntent.getService(this, 1, new Intent(this, ChatService.class).setAction(EXIT), im);
    Notification n = new Notification.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_work)
        .setContentTitle("Work Chat")
        .setContentText("Keeps the line to your PC open. Exit closes it.")
        .setContentIntent(open)
        .setOngoing(true)
        .addAction(new Notification.Action.Builder(null, "Exit", exit).build())
        .build();
    if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
    else startForeground(1, n);
    return START_NOT_STICKY; // after Android ends the process itself, the app opens again from its icon
  }

  // The window swiped away: the line stays (only Exit or Stop end it).
  @Override public void onTaskRemoved(Intent root) { }

  @Override public IBinder onBind(Intent intent) { return null; }
}
