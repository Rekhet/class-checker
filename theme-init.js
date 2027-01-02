"use strict";
// Apply a saved theme before first paint (external file so strict CSP needs no 'unsafe-inline').
try {
  var th = localStorage.getItem("snu_theme");
  if (th === "light" || th === "dark") document.documentElement.dataset.theme = th;
} catch (e) {}
