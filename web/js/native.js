/* Early event hub: the Android shell calls window.__native.emit(...) and onBack(). */
(function () {
  var handlers = {};
  window.__native = {
    on: function (ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    emit: function (ev, payload) {
      (handlers[ev] || []).slice().forEach(function (fn) { try { fn(payload); } catch (e) { console.error(e); } });
    },
    onBack: function () { return window.__backHandler ? !!window.__backHandler() : false; }
  };
})();

/* Old or broken WebView? Say so instead of leaving a blank screen. */
(function () {
  function warn() {
    if (window.__ready || document.getElementById('compat-warn')) return;
    var d = document.createElement('div');
    d.id = 'compat-warn';
    d.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:28px;background:#fff;color:#12151c;font:16px/1.5 sans-serif;text-align:center';
    d.textContent = 'Cyber Hayat Basirah needs a newer Android System WebView. Open Google Play, update "Android System WebView" and "Google Chrome", then reopen the app.';
    document.documentElement.appendChild(d);
  }
  var ok = typeof WebAssembly === 'object' && typeof Promise !== 'undefined' && !!Array.prototype.flat && typeof ResizeObserver !== 'undefined';
  if (!ok) { document.addEventListener('DOMContentLoaded', warn); return; }
  setTimeout(warn, 12000);
  window.addEventListener('error', function (e) { if (e && e.message && /SyntaxError|Unexpected token/.test(e.message)) warn(); });
})();
