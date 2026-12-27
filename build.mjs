import fs from "node:fs/promises";
import path from "node:path";
import { transform } from "esbuild";
import JavaScriptObfuscator from "javascript-obfuscator";
import { minify } from "html-minifier-terser";

const root = process.cwd();
const out = path.join(root, "dist");
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });

const html = await fs.readFile(path.join(root, "index.html"), "utf8");
const app = await fs.readFile(path.join(root, "app.js"), "utf8");
const css = await fs.readFile(path.join(root, "style.css"), "utf8");
const worker = await fs.readFile(path.join(root, "stockfish-worker.js"), "utf8");

// Keep the browser-facing filenames stable so existing relative worker and asset URLs continue to work.
const minifiedApp = await transform(app, {
  loader: "js",
  minify: true,
  target: "es2020"
});
const protectedApp = JavaScriptObfuscator.obfuscate(minifiedApp.code, {
  compact: true,
  simplify: true,
  stringArray: true,
  stringArrayThreshold: 0.65,
  rotateStringArray: true,
  identifierNamesGenerator: "hexadecimal",
  renameGlobals: false,
  selfDefending: false,
  controlFlowFlattening: false,
  deadCodeInjection: false
}).getObfuscatedCode();

const minifiedCss = await transform(css, { loader: "css", minify: true });
const minifiedHtml = await minify(html, {
  collapseWhitespace: true,
  removeComments: true,
  minifyCSS: true,
  minifyJS: false,
  removeAttributeQuotes: false
});

await fs.cp(path.join(root, "assets"), path.join(out, "assets"), { recursive: true });

await Promise.all([
  fs.writeFile(path.join(out, "index.html"), minifiedHtml),
  fs.writeFile(path.join(out, "app.js"), protectedApp),
  fs.writeFile(path.join(out, "style.css"), minifiedCss.code),
  fs.writeFile(path.join(out, "stockfish-worker.js"), worker)
]);

for (const optional of ["favicon.ico", "favicon.svg", "robots.txt", "sitemap.xml", "CNAME"]) {
  try { await fs.copyFile(path.join(root, optional), path.join(out, optional)); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}
console.log("ChessVerse production build created in dist/");
