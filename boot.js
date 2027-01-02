"use strict";
// Cache-bust entry scripts in strict order (config.js before loader.js) without inline JS.
(function () {
  var v = Date.now();
  window.__ASSET_VER = v;
  ["config.js", "loader.js"].forEach(function (src) {
    var s = document.createElement("script");
    s.src = src + "?v=" + v;
    s.async = false;
    document.head.appendChild(s);
  });
})();
