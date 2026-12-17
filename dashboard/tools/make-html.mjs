// HTML 한 파일 만들기: dist-html/index.html 에 설정(config)을 넣어 저장
//
//   npm run html                 -> public/config.json 사용   -> dist-html/osan-fems.html
//   npm run html -- demo         -> public/config.demo.json  -> dist-html/osan-fems-demo.html
//
// 결과 파일에는 비밀 문자열이 들어 있으므로 공유·게시하지 말 것 (dist-html 은 저장소에서 제외됨)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const name = process.argv[2];
const cfgFile = path.join(root, "public", name ? `config.${name}.json` : "config.json");
if (!fs.existsSync(cfgFile)) {
  console.error(`설정 파일이 없습니다: ${cfgFile}\n  public/config.example.json 을 복사해 config.json 을 만드세요.`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
if (!cfg.dbUrl || !cfg.secret || cfg.secret === "SECRET_HERE") {
  console.error("설정 파일의 dbUrl·secret 값을 확인하세요");
  process.exit(1);
}
const src = path.join(root, "dist-html", "index.html");
let html = fs.readFileSync(src, "utf8");
const tag = `<script id="fems-config" type="application/json">${JSON.stringify(cfg).replace(/</g, "\\u003c")}</script>`;
html = html.replace("</head>", tag + "\n</head>");
const out = path.join(root, "dist-html", name ? `osan-fems-${name}.html` : "osan-fems.html");
fs.writeFileSync(out, html);
fs.unlinkSync(src);
console.log(`만듦: ${path.relative(root, out)} (${(html.length / 1024).toFixed(0)} KB) — 더블클릭해서 브라우저로 여세요`);
