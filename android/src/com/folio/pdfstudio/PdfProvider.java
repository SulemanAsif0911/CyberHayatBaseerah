package com.folio.pdfstudio;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

/** Read-only provider that lets other apps receive files we share (cache/share). */
public class PdfProvider extends ContentProvider {
    static final String AUTHORITY = "com.folio.pdfstudio.files";

    static File shareDir(android.content.Context c) {
        File d = new File(c.getCacheDir(), "share");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    static File picksDir(android.content.Context c) {
        File d = new File(c.getCacheDir(), "picks");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    /** Writable target handed to the camera app: content://authority/cam/<name> -> cache/picks/<name>. */
    static Uri camUri(String fileName) {
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath("cam").appendPath(fileName).build();
    }

    private boolean isCam(Uri uri) {
        java.util.List<String> seg = uri.getPathSegments();
        return seg.size() == 2 && "cam".equals(seg.get(0));
    }

    static Uri uriFor(String fileName) {
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(fileName).build();
    }

    private File resolve(Uri uri) throws FileNotFoundException {
        String name = uri.getLastPathSegment();
        if (name == null) throw new FileNotFoundException();
        boolean cam = isCam(uri);
        File dir = cam ? picksDir(getContext()) : shareDir(getContext());
        File f = new File(dir, Util.safeName(name));
        if (!Util.isInside(dir, f) || (!cam && !f.isFile())) throw new FileNotFoundException(name);
        return f;
    }

    @Override public boolean onCreate() { return true; }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (isCam(uri)) {
            File f = resolve(uri);
            boolean write = mode.indexOf('w') >= 0;
            int m = write
                    ? ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_CREATE
                      | (mode.indexOf('t') >= 0 || "w".equals(mode) ? ParcelFileDescriptor.MODE_TRUNCATE : 0)
                    : ParcelFileDescriptor.MODE_READ_ONLY;
            return ParcelFileDescriptor.open(f, m);
        }
        if (!"r".equals(mode)) throw new SecurityException("read-only");
        return ParcelFileDescriptor.open(resolve(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        try {
            File f = resolve(uri);
            String[] cols = projection != null ? projection
                    : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
            MatrixCursor c = new MatrixCursor(cols, 1);
            Object[] row = new Object[cols.length];
            for (int i = 0; i < cols.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = f.getName();
                else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = f.length();
            }
            c.addRow(row);
            return c;
        } catch (FileNotFoundException e) {
            return null;
        }
    }

    @Override
    public String getType(Uri uri) {
        String n = uri.getLastPathSegment();
        return n == null ? "application/octet-stream" : Util.mimeFor(n);
    }

    @Override public Uri insert(Uri uri, ContentValues v) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
}
