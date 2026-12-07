package work.chat.android;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;

import java.io.File;
import java.io.FileNotFoundException;

// Android 8 and 9 (no MediaStore.Downloads there): a file from the PC kept in the app's own Downloads
// folder (Downloads.java), given to the app that opens it as content://work.chat.android.files/<name>,
// read-only. A file:// link ended the app: Android refuses to pass one to another app since 7.
public final class Files extends ContentProvider {
  static final String AUTHORITY = "work.chat.android.files";

  static Uri uriFor(File f) { return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(f.getName()).build(); }

  // Only a file right in that folder, by its name.
  private File fileOf(Uri uri) throws FileNotFoundException {
    String name = uri.getLastPathSegment();
    File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
    if (dir == null || name == null || name.isEmpty() || name.contains("/") || name.contains("\\") || name.equals(".") || name.equals("..")) throw new FileNotFoundException();
    File f = new File(dir, name);
    if (!f.isFile()) throw new FileNotFoundException();
    return f;
  }

  @Override public boolean onCreate() { return true; }

  @Override public String getType(Uri uri) {
    String name = uri.getLastPathSegment();
    String ext = name == null ? null : MimeTypeMap.getFileExtensionFromUrl(Uri.encode(name));
    String mime = ext == null || ext.isEmpty() ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
    return mime == null ? "application/octet-stream" : mime;
  }

  @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
    if (mode != null && !mode.equals("r")) throw new FileNotFoundException("Read only.");
    return ParcelFileDescriptor.open(fileOf(uri), ParcelFileDescriptor.MODE_READ_ONLY);
  }

  @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
    File f;
    try { f = fileOf(uri); } catch (FileNotFoundException e) { return null; }
    MatrixCursor c = new MatrixCursor(new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE });
    c.addRow(new Object[] { f.getName(), f.length() });
    return c;
  }

  @Override public Uri insert(Uri uri, ContentValues v) { throw new UnsupportedOperationException("Read only."); }
  @Override public int delete(Uri uri, String s, String[] a) { throw new UnsupportedOperationException("Read only."); }
  @Override public int update(Uri uri, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException("Read only."); }
}
