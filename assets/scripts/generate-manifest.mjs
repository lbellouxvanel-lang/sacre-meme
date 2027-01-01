import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const photosDir = path.join(root, "assets", "photos");
const manifestPath = path.join(root, "assets", "manifest.json");

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const files = fs.existsSync(photosDir)
  ? fs.readdirSync(photosDir)
      .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
      .sort((a, b) => a.localeCompare(b, "fr"))
      .map((f) => `assets/photos/${f}`)
  : [];

manifest.photos = files;
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`${files.length} photos ajoutées dans assets/manifest.json`);