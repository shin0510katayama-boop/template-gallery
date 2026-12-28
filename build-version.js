const fs = require("fs");

const { version } = require("./package.json");
const builtAt = new Date().toISOString();

// iPhone用の埋め込みと、ルートから直接取得される画像を同じ180px版にそろえる。
const touchIcon = fs.readFileSync("icons/icon-180.png");
for (const file of [
  "apple-touch-icon.png",
  "apple-touch-icon-precomposed.png",
  "apple-touch-icon-180x180.png",
  "apple-touch-icon-180x180-precomposed.png",
]) {
  fs.writeFileSync(file, touchIcon);
}

// HTMLとmanifestで参照する画像・スタイル・スクリプトの版をそろえる。
function versionUrls(text) {
  return text.replace(
    /\b(icons\/icon-\d+\.png|manifest\.json|style\.css|field\.css|version\.js|app\.js|sync-merge\.js|frame-vault\.js|roster\.js|report\.js|suggest\.js|sync\.js)\?v=[\w.-]+/g,
    (_, url) => `${url}?v=${version}`
  );
}

const html = fs.readFileSync("index.html", "utf8").replace(
  /(<link rel="apple-touch-icon"[^>]*href=")data:image\/png;base64,[^"]+/,
  (_, prefix) => prefix + "data:image/png;base64," + touchIcon.toString("base64")
);
fs.writeFileSync("index.html", versionUrls(html));
fs.writeFileSync("manifest.json", versionUrls(fs.readFileSync("manifest.json", "utf8")));

fs.writeFileSync(
  "version.js",
  `window.APP_VERSION = ${JSON.stringify(version)};\nwindow.APP_BUILT_AT = ${JSON.stringify(builtAt)};\n`
);
