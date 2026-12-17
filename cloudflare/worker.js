// Cloudflare Worker: 대시보드(HTML 한 파일)를 보여 주고, Firebase 요청을 대신 전달
//
// - 비밀 문자열은 Worker 비밀값(FEMS_SECRET)으로만 저장 → 브라우저·HTML에는 드러나지 않음
// - 브라우저는 /fems/_/... 로 요청, Worker가 FIREBASE_URL/fems/{FEMS_SECRET}/... 로 바꿔 전달
// - 읽기(GET)는 모두 허용. 쓰기는 대시보드가 만드는 _daily(일별 요약)·_meta(설비 매핑·시계 보정)만 허용
//   → 사이트 주소를 아는 사람도 1분 원본 기록(log)은 지우거나 바꿀 수 없음
// - SITE_PASSWORD 를 설정하면 접속할 때 아이디(아무거나)/비밀번호를 물음 (설정 안 하면 누구나 열람)
//
// __HTML__ 자리는 deploy.mjs 가 dashboard/dist-html 결과로 채움
const HTML = __HTML__;

const JSON_HDR = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

export default {
  async fetch(req, env) {
    if (env.SITE_PASSWORD && !authorized(req, env.SITE_PASSWORD)) {
      return new Response("비밀번호가 필요합니다", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="osan-fems", charset="UTF-8"' } });
    }
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/fems\/_(\/.*)?\.json$/);
    if (m) return proxy(req, env, m[1] || "", url.search);
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Robots-Tag": "noindex" } });
    }
    return new Response("Not found", { status: 404 });
  },
};

async function proxy(req, env, rest, search) {
  const method = req.method === "POST" ? (req.headers.get("X-HTTP-Method-Override") || "POST") : req.method;
  const writable = /^\/(_daily|_meta)(\/|$)/.test(rest);
  if (method !== "GET" && !(writable && (method === "PUT" || method === "PATCH" || method === "DELETE"))) {
    return new Response(JSON.stringify({ error: "이 사이트에서는 " + method + " " + (rest || "/") + " 를 할 수 없습니다 (원본 보호)" }), { status: 403, headers: JSON_HDR });
  }
  const target = env.FIREBASE_URL.replace(/\/+$/, "") + "/fems/" + encodeURIComponent(env.FEMS_SECRET) + rest + ".json" + search;
  const r = await fetch(target, {
    method,
    headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
    body: method === "GET" || method === "DELETE" ? undefined : await req.text(),
  });
  return new Response(r.body, { status: r.status, headers: JSON_HDR });
}

function authorized(req, pw) {
  const h = req.headers.get("Authorization") || "";
  if (!h.startsWith("Basic ")) return false;
  try {
    const dec = new TextDecoder().decode(Uint8Array.from(atob(h.slice(6)), (c) => c.charCodeAt(0)));
    return dec.slice(dec.indexOf(":") + 1) === pw;
  } catch { return false; }
}
