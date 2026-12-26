import { cpSync, copyFileSync } from "node:fs";
import { build } from "esbuild";

cpSync("public", "dist", { recursive: true });
const font = "node_modules/@fontsource-variable/space-grotesk";
copyFileSync(font + "/files/space-grotesk-latin-wght-normal.woff2", "dist/space.woff2");
copyFileSync(font + "/LICENSE", "dist/font-license.txt");
await build({ entryPoints: ["app.js"], bundle: true, outfile: "dist/app.js", format: "esm" });
