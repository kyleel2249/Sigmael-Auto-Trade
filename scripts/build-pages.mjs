/**
 * Output for the Cloudflare Pages project connected to this repository.
 * The application runs only on the Android app, so this is a static notice: no code, data or trading.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";

const releases = "https://github.com/kyleel2249/Sigmael-Auto-Trade/releases/latest";
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await writeFile("dist/index.html", `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="description" content="Sigmael Auto Trade runs on the Android app."><title>Sigmael Auto Trade</title></head><body><main><h1>Sigmael Auto Trade</h1><p>Sigmael runs on your Android phone and connects to Bitget directly.</p><p><a href="${releases}">Download the latest app</a></p></main></body></html>\n`);
console.log("Static notice written to dist/");
