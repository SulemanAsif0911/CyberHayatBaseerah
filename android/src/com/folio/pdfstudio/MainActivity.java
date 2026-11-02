package com.folio.pdfstudio;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.print.PrintManager;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashSet;
import java.util.Set;

/**
 * Hosts the whole UI in a single WebView (assets/www) and exposes a tiny, audited native bridge
 * for the things a web page cannot do: document pickers, saving/sharing/printing, system bars.
 */
public class MainActivity extends Activity {
    private static final String TAG = "CyberHayatBasirah";
    private static final int RC_OPEN = 101, RC_CREATE = 102, RC_CHOOSER = 103, RC_TREE = 104, RC_PICK = 105, RC_CAMERA = 106;

    private WebView web;
    private AssetServer server;
    private File docsDir, exportDir, picksDir;
    private String pickReq, camReq;
    private File camFile;
    private int pickCounter = 0;

    private volatile boolean jsReady = false;
    private String pendingDoc = null;
    private ValueCallback<Uri[]> fileCallback;

    // state for in-flight system pickers
    private PendingSave pendingSave;
    private JSONArray pendingTree;

    // system bar state
    private boolean fullscreen = false, darkStatusIcons = true, darkNavIcons = true;

    private static final class PendingSave {
        final File file; final String mime, displayName, docId;
        PendingSave(File f, String m, String d, String id) { file = f; mime = m; displayName = d; docId = id; }
    }

    // ------------------------------------------------------------------ lifecycle

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        docsDir = new File(getFilesDir(), "docs");
        exportDir = new File(getCacheDir(), "exports");
        picksDir = PdfProvider.picksDir(this);
        docsDir.mkdirs();
        exportDir.mkdirs();
        cleanDir(exportDir);
        cleanDir(picksDir);
        cleanDir(PdfProvider.shareDir(this));

        server = new AssetServer(this, docsDir, picksDir);

        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        boolean night = (getResources().getConfiguration().uiMode
                & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        web.setBackgroundColor(night ? 0xFF111214 : 0xFFF6F5F3);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        root.setBackgroundColor(night ? 0xFF111214 : 0xFFF6F5F3);
        // draw below the system bars / keyboard on every Android version (edge-to-edge devices included)
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override public WindowInsets onApplyWindowInsets(View v, WindowInsets in) {
                v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(),
                        in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
                return in.consumeSystemWindowInsets();
            }
        });
        setContentView(root);
        // keep web content clear of system bars / display cutouts on every Android version
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override public android.view.WindowInsets onApplyWindowInsets(View v, android.view.WindowInsets in) {
                v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
                return in.consumeSystemWindowInsets();
            }
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(textZoom());
        s.setGeolocationEnabled(false);
        s.setSaveFormData(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setLongClickable(true);
        WebView.setWebContentsDebuggingEnabled(false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return server.handle(r);
            }

            // API 24+ overload (compiled against the API 23 stubs, hence no @Override)
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (AssetServer.HOST.equals(u.getHost())) return false;
                openExternal(u.toString());
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                try {
                    startActivityForResult(p.createIntent(), RC_CHOOSER);
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    cb.onReceiveValue(null);
                    toast("No file picker available");
                }
                return true;
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }
        });

        web.addJavascriptInterface(new Bridge(), "AndroidNative");
        web.loadUrl("https://" + AssetServer.HOST + "/index.html");

        if (state == null) handleIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); }
    @Override protected void onPause() { if (web != null) web.onPause(); super.onPause(); }

    @Override
    protected void onDestroy() {
        if (web != null) {
            ViewGroup parent = (ViewGroup) web.getParent();
            if (parent != null) parent.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (web == null || !jsReady) { super.onBackPressed(); return; }
        web.evaluateJavascript(
                "(function(){try{return !!(window.__native&&window.__native.onBack&&window.__native.onBack());}catch(e){return false;}})()",
                new ValueCallback<String>() {
                    @Override public void onReceiveValue(String v) {
                        if (!"true".equals(v)) MainActivity.super.onBackPressed();
                    }
                });
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && fullscreen) applySystemUi();
    }

    // ------------------------------------------------------------------ incoming files

    private void handleIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(action)) {
            uri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            Object o = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (o instanceof Uri) uri = (Uri) o;
        }
        if (uri == null) return;
        setIntent(new Intent(Intent.ACTION_MAIN));
        importUri(uri, 0);
    }

    /** Copies the document into app storage on a worker thread, then tells the page. */
    private void importUri(final Uri uri, final int grantFlags) {
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    JSONObject doc = copyToDocs(uri, grantFlags);
                    deliverDoc(doc);
                } catch (Exception e) {
                    Log.w(TAG, "import failed", e);
                    emitError("Could not open this file. " + (e.getMessage() == null ? "" : e.getMessage()));
                }
            }
        }, "folio-import").start();
    }

    private JSONObject copyToDocs(Uri uri, int grantFlags) throws IOException, JSONException {
        ContentResolver cr = getContentResolver();
        if ((grantFlags & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) != 0) {
            try {
                cr.takePersistableUriPermission(uri, grantFlags
                        & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
            } catch (Exception ignored) { /* not persistable: fine, we keep our own copy */ }
        }
        String name = queryName(cr, uri);
        String id = Util.sha1Hex16(uri.toString());
        File tmp = new File(docsDir, id + ".part");
        File dest = new File(docsDir, id + ".pdf");

        InputStream in = null;
        OutputStream out = null;
        long size;
        try {
            in = cr.openInputStream(uri);
            if (in == null) throw new IOException("The file could not be read.");
            out = new FileOutputStream(tmp);
            size = Util.copy(in, out);
        } catch (SecurityException e) {
            throw new IOException("Permission denied. Use “Open PDF” to pick the file.");
        } finally {
            Util.close(in);
            Util.close(out);
        }
        if (size <= 0) { tmp.delete(); throw new IOException("The file is empty."); }
        dest.delete();
        if (!tmp.renameTo(dest)) throw new IOException("Could not store the file.");

        boolean writable = false;
        if ("content".equals(uri.getScheme())) {
            writable = checkUriPermission(uri, Process.myPid(), Process.myUid(),
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        }
        JSONObject o = new JSONObject();
        o.put("id", id);
        o.put("name", name);
        o.put("size", size);
        o.put("uri", uri.toString());
        o.put("writable", writable);
        return o;
    }

    private static String queryName(ContentResolver cr, Uri uri) {
        Cursor c = null;
        try {
            c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (c != null && c.moveToFirst()) {
                String n = c.getString(0);
                if (n != null && !n.isEmpty()) return n;
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        String seg = uri.getLastPathSegment();
        return seg == null ? "document.pdf" : seg;
    }

    private void deliverDoc(JSONObject doc) {
        synchronized (this) {
            if (!jsReady) {
                pendingDoc = doc.toString();
                return;
            }
        }
        emit("docOpened", doc);
    }

    // ------------------------------------------------------------------ JS events

    private void emit(final String event, final JSONObject payload) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (web == null) return;
                web.evaluateJavascript("window.__native&&window.__native.emit("
                        + JSONObject.quote(event) + "," + payload.toString() + ")", null);
            }
        });
    }

    private void emitError(String message) {
        try { emit("error", new JSONObject().put("message", message)); } catch (JSONException ignored) { }
    }

    private void emitExport(String mode, boolean ok, String message, JSONObject extra) {
        try {
            JSONObject o = extra != null ? extra : new JSONObject();
            o.put("mode", mode);
            o.put("ok", ok);
            if (message != null) o.put("message", message);
            emit("exportResult", o);
        } catch (JSONException ignored) { }
    }

    // ------------------------------------------------------------------ activity results

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        switch (req) {
            case RC_CHOOSER:
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
                    fileCallback = null;
                }
                break;
            case RC_PICK:
                finishPick(res, data);
                break;
            case RC_CAMERA:
                finishCamera(res);
                break;
            case RC_OPEN:
                if (res == RESULT_OK && data != null && data.getData() != null) {
                    importUri(data.getData(), data.getFlags());
                } else {
                    emit("pickCancelled", new JSONObject());
                }
                break;
            case RC_CREATE:
                finishSaveAs(res, data);
                break;
            case RC_TREE:
                finishTreeExport(res, data);
                break;
            default:
                break;
        }
    }

    /** Copies every picked uri into cache/picks (worker thread) and tells the page. */
    private void finishPick(int res, final Intent data) {
        final String req = pickReq;
        pickReq = null;
        if (req == null) return;
        final java.util.ArrayList<Uri> uris = new java.util.ArrayList<Uri>();
        if (res == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                ClipData cd = data.getClipData();
                for (int i = 0; i < cd.getItemCount(); i++) if (cd.getItemAt(i).getUri() != null) uris.add(cd.getItemAt(i).getUri());
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
        }
        new Thread(new Runnable() {
            @Override public void run() {
                JSONArray files = new JSONArray();
                String err = null;
                for (Uri u : uris) {
                    InputStream in = null;
                    OutputStream out = null;
                    try {
                        String name = queryName(getContentResolver(), u);
                        String stored = "p" + (pickCounter++) + "_" + Util.safeName(name);
                        File dst = new File(picksDir, stored);
                        in = getContentResolver().openInputStream(u);
                        if (in == null) throw new IOException("unreadable");
                        out = new FileOutputStream(dst);
                        long n = Util.copy(in, out);
                        String mime = getContentResolver().getType(u);
                        JSONObject o = new JSONObject();
                        o.put("name", name);
                        o.put("stored", stored);
                        o.put("size", n);
                        o.put("mime", mime == null ? Util.mimeFor(name) : mime);
                        files.put(o);
                    } catch (Exception e) {
                        Log.w(TAG, "pick copy failed", e);
                        err = "Some files could not be read.";
                    } finally {
                        Util.close(in);
                        Util.close(out);
                    }
                }
                try {
                    JSONObject r = new JSONObject();
                    r.put("reqId", req);
                    r.put("files", files);
                    if (err != null) r.put("error", err);
                    emit("filesPicked", r);
                } catch (JSONException ignored) { }
            }
        }, "folio-pick").start();
    }

    private void finishCamera(int res) {
        final String req = camReq;
        final File f = camFile;
        camReq = null;
        camFile = null;
        if (req == null) return;
        try {
            JSONObject r = new JSONObject();
            r.put("reqId", req);
            if (res == RESULT_OK && f != null && f.isFile() && f.length() > 0) {
                r.put("ok", true);
                r.put("stored", f.getName());
                r.put("size", f.length());
            } else {
                r.put("ok", false);
                if (f != null) f.delete();
            }
            emit("cameraResult", r);
        } catch (JSONException ignored) { }
    }

    private void finishSaveAs(int res, Intent data) {
        final PendingSave ps = pendingSave;
        pendingSave = null;
        if (ps == null) return;
        if (res != RESULT_OK || data == null || data.getData() == null) {
            emitExport("saveas", false, "cancelled", null);
            return;
        }
        final Uri uri = data.getData();
        final int flags = data.getFlags();
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    long n = writeFileToUri(ps.file, uri);
                    if (n != ps.file.length()) throw new IOException("Short write");
                    try {
                        getContentResolver().takePersistableUriPermission(uri, flags
                                & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
                    } catch (Exception ignored) { }
                    if (ps.docId != null && !ps.docId.isEmpty()) replaceStoredDoc(ps.docId, ps.file);
                    JSONObject extra = new JSONObject();
                    extra.put("uri", uri.toString());
                    extra.put("name", queryName(getContentResolver(), uri));
                    extra.put("writable", true);
                    emitExport("saveas", true, null, extra);
                } catch (Exception e) {
                    Log.w(TAG, "save as failed", e);
                    emitExport("saveas", false, "Could not save the file: " + e.getMessage(), null);
                } finally {
                    ps.file.delete();
                }
            }
        }, "folio-saveas").start();
    }

    private void finishTreeExport(int res, Intent data) {
        final JSONArray items = pendingTree;
        pendingTree = null;
        if (items == null) return;
        if (res != RESULT_OK || data == null || data.getData() == null) {
            emitExport("tree", false, "cancelled", null);
            return;
        }
        final Uri tree = data.getData();
        new Thread(new Runnable() {
            @Override public void run() {
                int okCount = 0;
                try {
                    Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree,
                            DocumentsContract.getTreeDocumentId(tree));
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject it = items.getJSONObject(i);
                        File f = exportFile(it.getString("tmp"));
                        if (!f.isFile()) continue;
                        Uri doc = DocumentsContract.createDocument(getContentResolver(), parent,
                                it.optString("mime", "application/octet-stream"), it.getString("name"));
                        if (doc == null) throw new IOException("Could not create " + it.getString("name"));
                        writeFileToUri(f, doc);
                        f.delete();
                        okCount++;
                    }
                    JSONObject extra = new JSONObject();
                    extra.put("count", okCount);
                    emitExport("tree", okCount > 0, okCount > 0 ? null : "Nothing was saved", extra);
                } catch (Exception e) {
                    Log.w(TAG, "tree export failed", e);
                    try {
                        JSONObject extra = new JSONObject();
                        extra.put("count", okCount);
                        emitExport("tree", false, "Could not save all files: " + e.getMessage(), extra);
                    } catch (JSONException ignored) { }
                }
            }
        }, "folio-tree").start();
    }

    // ------------------------------------------------------------------ file helpers

    private File exportFile(String name) { return new File(exportDir, Util.safeName(name)); }

    private long writeFileToUri(File src, Uri uri) throws IOException {
        InputStream in = null;
        OutputStream out = null;
        try {
            in = new FileInputStream(src);
            out = getContentResolver().openOutputStream(uri, "wt");
            if (out == null) throw new IOException("Cannot open destination");
            return Util.copy(in, out);
        } finally {
            Util.close(in);
            Util.close(out);
        }
    }

    private void replaceStoredDoc(String docId, File src) {
        String id = Util.safeName(docId);
        File tmp = new File(docsDir, id + ".part");
        File dest = new File(docsDir, id + ".pdf");
        InputStream in = null;
        OutputStream out = null;
        try {
            in = new FileInputStream(src);
            out = new FileOutputStream(tmp);
            Util.copy(in, out);
        } catch (IOException e) {
            tmp.delete();
            return;
        } finally {
            Util.close(in);
            Util.close(out);
        }
        dest.delete();
        if (!tmp.renameTo(dest)) tmp.delete();
    }

    private static void cleanDir(File d) {
        File[] fs = d.listFiles();
        if (fs == null) return;
        for (File f : fs) if (f.isFile()) f.delete();
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration c) {
        super.onConfigurationChanged(c);
        if (web != null) web.getSettings().setTextZoom(textZoom());
    }

    /** Follows the system font-size setting, within limits the layouts are built for. */
    private int textZoom() {
        float fs = getResources().getConfiguration().fontScale;
        if (fs < 1f) fs = 1f;
        if (fs > 1.3f) fs = 1.3f;
        return Math.round(100 * fs);
    }

    private void toast(final String msg) {
        runOnUiThread(new Runnable() {
            @Override public void run() { Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show(); }
        });
    }

    private void openExternal(String url) {
        try {
            Uri u = Uri.parse(url);
            String sc = u.getScheme();
            if (sc == null) return;
            sc = sc.toLowerCase();
            if (!(sc.equals("http") || sc.equals("https") || sc.equals("mailto") || sc.equals("tel"))) return;
            Intent i = new Intent(Intent.ACTION_VIEW, u);
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(i);
        } catch (Exception e) {
            toast("No app can open this link");
        }
    }

    // ------------------------------------------------------------------ system bars

    private void applySystemUi() {
        int f = View.SYSTEM_UI_FLAG_LAYOUT_STABLE;
        if (darkStatusIcons) f |= 0x00002000;               // SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        if (darkNavIcons) f |= 0x00000010;                  // SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        if (fullscreen) {
            f |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
        }
        getWindow().getDecorView().setSystemUiVisibility(f);
    }

    // ------------------------------------------------------------------ JS bridge

    final class Bridge {
        @JavascriptInterface
        public String info() {
            try {
                return new JSONObject().put("version", "1.6.2").put("sdk", Build.VERSION.SDK_INT)
                        .put("model", Build.MODEL).toString();
            } catch (JSONException e) { return "{}"; }
        }

        /** Called once by the page when it is ready; returns a document opened before that. */
        @JavascriptInterface
        public String takePendingDoc() {
            synchronized (MainActivity.this) {
                jsReady = true;
                String p = pendingDoc;
                pendingDoc = null;
                return p == null ? "" : p;
            }
        }

        @JavascriptInterface
        public void pickPdf() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("application/pdf");
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    try {
                        startActivityForResult(i, RC_OPEN);
                    } catch (ActivityNotFoundException e) {
                        toast("No file picker available");
                    }
                }
            });
        }

        /** mimesCsv e.g. "image/*,application/pdf"; result arrives as the 'filesPicked' event. */
        @JavascriptInterface
        public void pickFiles(final String mimesCsv, final boolean multiple, final String reqId) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    String[] mimes = (mimesCsv == null || mimesCsv.isEmpty()) ? new String[]{"*/*"} : mimesCsv.split(",");
                    Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType(mimes.length == 1 ? mimes[0] : "*/*");
                    if (mimes.length > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, mimes);
                    i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                    pickReq = reqId;
                    try {
                        startActivityForResult(Intent.createChooser(i, "Choose files"), RC_PICK);
                    } catch (ActivityNotFoundException e) {
                        pickReq = null;
                        toast("No file picker available");
                        try { emit("filesPicked", new JSONObject().put("reqId", reqId).put("files", new JSONArray())); }
                        catch (JSONException ignored) { }
                    }
                }
            });
        }

        /** Opens the camera app; result arrives as the 'cameraResult' event. */
        @JavascriptInterface
        public void captureImage(final String reqId) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    File f = new File(picksDir, "cam" + System.currentTimeMillis() + ".jpg");
                    Uri out = PdfProvider.camUri(f.getName());
                    Intent i = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
                    i.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, out);
                    i.setClipData(ClipData.newRawUri("", out));
                    i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    camFile = f;
                    camReq = reqId;
                    try {
                        startActivityForResult(i, RC_CAMERA);
                    } catch (Exception e) {
                        camFile = null;
                        camReq = null;
                        toast("No camera app available");
                        try { emit("cameraResult", new JSONObject().put("reqId", reqId).put("ok", false)); }
                        catch (JSONException ignored) { }
                    }
                }
            });
        }

        @JavascriptInterface
        public void clearPicks() { cleanDir(picksDir); }

        // ---- export pipeline: begin → chunk* → commit -------------------------------------

        @JavascriptInterface
        public boolean exportBegin(String name) {
            File f = exportFile(name);
            f.delete();
            try { return f.createNewFile(); } catch (IOException e) { return false; }
        }

        @JavascriptInterface
        public boolean exportChunk(String name, String base64) {
            FileOutputStream out = null;
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                out = new FileOutputStream(exportFile(name), true);
                out.write(data);
                return true;
            } catch (Exception e) {
                Log.w(TAG, "chunk failed", e);
                return false;
            } finally {
                Util.close(out);
            }
        }

        @JavascriptInterface
        public void discardExport(String name) { exportFile(name).delete(); }

        /** mode: saveas | overwrite | share | print */
        @JavascriptInterface
        public void exportCommit(final String name, final String mode, final String mime,
                                 final String displayName, final String docId, final String uri) {
            final File f = exportFile(name);
            if (!f.isFile() || f.length() == 0) { emitExport(mode, false, "Nothing to save", null); return; }
            final String safeDisplay = Util.safeName(displayName);
            final String type = (mime == null || mime.isEmpty()) ? "application/pdf" : mime;

            if ("saveas".equals(mode)) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        pendingSave = new PendingSave(f, type, safeDisplay, docId);
                        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                        i.addCategory(Intent.CATEGORY_OPENABLE);
                        i.setType(type);
                        i.putExtra(Intent.EXTRA_TITLE, safeDisplay);
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                        try {
                            startActivityForResult(i, RC_CREATE);
                        } catch (ActivityNotFoundException e) {
                            pendingSave = null;
                            emitExport("saveas", false, "No file picker available", null);
                        }
                    }
                });
            } else if ("overwrite".equals(mode)) {
                new Thread(new Runnable() {
                    @Override public void run() {
                        try {
                            if (uri == null || uri.isEmpty()) throw new IOException("no target");
                            long n = writeFileToUri(f, Uri.parse(uri));
                            if (n != f.length()) throw new IOException("Short write");
                            if (docId != null && !docId.isEmpty()) replaceStoredDoc(docId, f);
                            emitExport("overwrite", true, null, null);
                        } catch (Exception e) {
                            Log.w(TAG, "overwrite failed", e);
                            JSONObject extra = new JSONObject();
                            try { extra.put("fallback", "saveas"); } catch (JSONException ignored) { }
                            emitExport("overwrite", false, e.getMessage(), extra);
                        } finally {
                            f.delete();
                        }
                    }
                }, "folio-overwrite").start();
            } else if ("share".equals(mode)) {
                new Thread(new Runnable() {
                    @Override public void run() {
                        try {
                            File dst = new File(PdfProvider.shareDir(MainActivity.this), safeDisplay);
                            dst.delete();
                            InputStream in = null;
                            OutputStream out = null;
                            try {
                                in = new FileInputStream(f);
                                out = new FileOutputStream(dst);
                                Util.copy(in, out);
                            } finally { Util.close(in); Util.close(out); }
                            f.delete();
                            final Uri shared = PdfProvider.uriFor(dst.getName());
                            runOnUiThread(new Runnable() {
                                @Override public void run() {
                                    Intent send = new Intent(Intent.ACTION_SEND);
                                    send.setType(type);
                                    send.putExtra(Intent.EXTRA_STREAM, shared);
                                    send.setClipData(ClipData.newRawUri("", shared));
                                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                                    try {
                                        startActivity(Intent.createChooser(send, "Share"));
                                        emitExport("share", true, null, null);
                                    } catch (Exception e) {
                                        emitExport("share", false, "Nothing to share with", null);
                                    }
                                }
                            });
                        } catch (Exception e) {
                            emitExport("share", false, e.getMessage(), null);
                        }
                    }
                }, "folio-share").start();
            } else if ("print".equals(mode)) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        try {
                            PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                            pm.print(safeDisplay, new FilePrintAdapter(f, safeDisplay), null);
                            emitExport("print", true, null, null);
                        } catch (Exception e) {
                            emitExport("print", false, e.getMessage(), null);
                        }
                    }
                });
            } else {
                emitExport(mode, false, "Unknown export mode", null);
            }
        }

        /** items: [{tmp, name, mime}] – asks for a folder and writes every file into it. */
        @JavascriptInterface
        public void exportMany(final String itemsJson) {
            try {
                final JSONArray items = new JSONArray(itemsJson);
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        pendingTree = items;
                        try {
                            startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), RC_TREE);
                        } catch (ActivityNotFoundException e) {
                            pendingTree = null;
                            emitExport("tree", false, "No folder picker available", null);
                        }
                    }
                });
            } catch (JSONException e) {
                emitExport("tree", false, "Bad request", null);
            }
        }

        // ---- storage housekeeping ----------------------------------------------------------

        @JavascriptInterface
        public void deleteDoc(String id) {
            new File(docsDir, Util.safeName(id) + ".pdf").delete();
        }

        /** Removes stored copies that are no longer referenced by the recent-files list. */
        @JavascriptInterface
        public void pruneDocs(String keepJson) {
            try {
                JSONArray arr = new JSONArray(keepJson);
                Set<String> keep = new HashSet<String>();
                for (int i = 0; i < arr.length(); i++) keep.add(Util.safeName(arr.getString(i)) + ".pdf");
                File[] fs = docsDir.listFiles();
                if (fs == null) return;
                for (File f : fs) if (f.isFile() && !keep.contains(f.getName())) f.delete();
            } catch (JSONException ignored) { }
        }

        // ---- system integration ------------------------------------------------------------

        @JavascriptInterface
        public void openExternal(final String url) {
            runOnUiThread(new Runnable() { @Override public void run() { MainActivity.this.openExternal(url); } });
        }

        @JavascriptInterface
        public void setBars(final String statusHex, final boolean darkStatus,
                            final String navHex, final boolean darkNav) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Window w = getWindow();
                        w.setStatusBarColor(Color.parseColor(statusHex));
                        w.setNavigationBarColor(Color.parseColor(navHex));
                        darkStatusIcons = darkStatus;
                        darkNavIcons = darkNav;
                        applySystemUi();
                    } catch (IllegalArgumentException ignored) { }
                }
            });
        }

        @JavascriptInterface
        public void setFullscreen(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override public void run() { fullscreen = on; applySystemUi(); }
            });
        }

        @JavascriptInterface
        public void setSecure(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (on) getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
                    else getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
                }
            });
        }

        @JavascriptInterface
        public void keepScreenOn(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override public void run() { if (web != null) web.setKeepScreenOn(on); }
            });
        }

        @JavascriptInterface
        public void copyText(final String text) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("text", text));
                }
            });
        }

        @JavascriptInterface
        public void quit() {
            runOnUiThread(new Runnable() { @Override public void run() { finish(); } });
        }
    }
}
