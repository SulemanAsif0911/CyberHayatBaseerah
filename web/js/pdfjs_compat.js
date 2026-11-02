// Classic-script shim: the rest of the app still says `window.pdfjsLib`; the engine behind it is PDFium.
(function () {
  var mod = null;
  var load = function () { return mod || (mod = import('./pdfium.js')); };
  var transform = function (a, b) {
    return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  };
  window.pdfjsLib = {
    AnnotationMode: { DISABLE: 0, ENABLE: 1, ENABLE_FORMS: 2, ENABLE_STORAGE: 3 },
    GlobalWorkerOptions: {},
    Util: { transform: transform },
    getDocument: function (params) {
      var task = { onPassword: null, promise: null, _inner: null, destroy: function () { if (task._inner) task._inner.destroy(); else task._dead = true; } };
      task.promise = load().then(function (m) {
        if (task._dead) throw new Error('Loading aborted');
        var inner = m.getDocument(params);
        task._inner = inner;
        inner.onPassword = function (update, reason) { if (task.onPassword) task.onPassword(update, reason); };
        if (!task.onPassword) inner.onPassword = null;
        return inner.promise;
      });
      return task;
    },
  };
})();
