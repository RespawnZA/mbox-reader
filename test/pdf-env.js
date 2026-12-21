import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("../site/", import.meta.url));

function loadUmd(file) {
  const module = { exports: {} };
  const fn = new vm.Script("(function (module, exports, self, window) {" + fs.readFileSync(site + file, "utf8") + "\n})", { filename: file }).runInThisContext();
  fn(module, module.exports, globalThis, globalThis);
  return module.exports;
}

export function loadPdfLibs() {
  return { lib: loadUmd("vendor/pdf-lib.min.js"), fontkit: loadUmd("vendor/fontkit.umd.min.js") };
}

export function loadFonts() {
  return {
    regularBytes: fs.readFileSync(site + "fonts/DejaVuSans.ttf"),
    boldBytes: fs.readFileSync(site + "fonts/DejaVuSans-Bold.ttf"),
  };
}
