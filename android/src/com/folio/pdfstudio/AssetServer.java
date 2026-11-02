package com.folio.pdfstudio;

import android.content.Context;
import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Answers every WebView request locally:
 *   https://appassets.androidplatform.net/<path>      -> assets/www/<path>
 *   https://appassets.androidplatform.net/__docs/<id> -> files/docs/<id>
 * Anything else is refused, so the app can never talk to the network.
 */
final class AssetServer {
    static final String HOST = "appassets.androidplatform.net";
    static final String CSP =
            "default-src 'none'; "
            + "script-src 'self' blob: 'wasm-unsafe-eval' 'unsafe-eval'; "
            + "style-src 'self' 'unsafe-inline'; "
            + "img-src 'self' data: blob:; "
            + "font-src 'self' data:; "
            + "connect-src 'self' blob: data:; "
            + "worker-src 'self' blob:; "
            + "child-src 'self' blob:; "
            + "media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

    private final AssetManager assets;
    private final File docsDir;
    private final File picksDir;

    AssetServer(Context ctx, File docsDir, File picksDir) {
        this.assets = ctx.getAssets();
        this.docsDir = docsDir;
        this.picksDir = picksDir;
    }

    WebResourceResponse handle(WebResourceRequest req) {
        Uri u = req.getUrl();
        String scheme = u.getScheme();
        if ("data".equals(scheme) || "blob".equals(scheme)) return null; // handled by Chromium itself
        if (!"https".equals(scheme) || !HOST.equals(u.getHost())) return status(403, "Blocked");

        String path = u.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
        if (path.contains("..")) return status(403, "Blocked");

        try {
            if (path.startsWith("/__docs/")) return serveDoc(path.substring("/__docs/".length()));
            if (path.startsWith("/__pick/")) return servePick(path.substring("/__pick/".length()));
            return serveAsset(path.substring(1));
        } catch (IOException e) {
            return status(404, "Not Found");
        }
    }

    private WebResourceResponse serveDoc(String name) throws IOException {
        String safe = Util.safeName(name);
        File f = new File(docsDir, safe);
        if (!f.isFile() || !Util.isInside(docsDir, f)) throw new IOException("missing");
        Map<String, String> h = baseHeaders();
        h.put("Content-Length", String.valueOf(f.length()));
        h.put("Cache-Control", "no-store");
        return new WebResourceResponse("application/pdf", null, 200, "OK", h, new FileInputStream(f));
    }

    /** Files the user picked or photographed, staged in cache/picks. */
    private WebResourceResponse servePick(String name) throws IOException {
        String safe = Util.safeName(name);
        File f = new File(picksDir, safe);
        if (!f.isFile() || !Util.isInside(picksDir, f)) throw new IOException("missing");
        Map<String, String> h = baseHeaders();
        h.put("Content-Length", String.valueOf(f.length()));
        h.put("Cache-Control", "no-store");
        return new WebResourceResponse("application/octet-stream", null, 200, "OK", h, new FileInputStream(f));
    }

    private WebResourceResponse serveAsset(String rel) throws IOException {
        InputStream in = assets.open("www/" + rel, AssetManager.ACCESS_STREAMING);
        String mime = Util.mimeFor(rel);
        Map<String, String> h = baseHeaders();
        if (mime.equals("text/html")) h.put("Content-Security-Policy", CSP);
        return new WebResourceResponse(mime, Util.isTextMime(mime) ? "UTF-8" : null, 200, "OK", h, in);
    }

    private static Map<String, String> baseHeaders() {
        Map<String, String> h = new HashMap<String, String>();
        h.put("X-Content-Type-Options", "nosniff");
        h.put("Referrer-Policy", "no-referrer");
        return h;
    }

    private static WebResourceResponse status(int code, String reason) {
        return new WebResourceResponse("text/plain", "UTF-8", code, reason, baseHeaders(),
                new ByteArrayInputStream(new byte[0]));
    }
}
