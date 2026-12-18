// SHA-256 · HMAC-SHA256 (순수 TS, 동기). 비밀번호 기록용 (lib/prefs.ts 머리말의 형식)
//
// crypto.subtle 은 https·localhost 에서만 쓸 수 있어서, 공장 안 PC에서 http:// 로 연 화면에서도 되도록 직접 계산함.
// 난수(salt)는 crypto.getRandomValues (http 에서도 사용 가능).
// Cloudflare Worker(cloudflare/worker.js)는 같은 형식을 WebCrypto 로 계산 → 두 쪽 결과가 같아야 함 (auth.test.ts 에서 node:crypto 와 대조)

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const bytesOf = (x: string | Uint8Array): Uint8Array => (typeof x === "string" ? utf8(x) : x);

/** SHA-256 (FIPS 180-4) */
export function sha256(input: string | Uint8Array): Uint8Array {
  const msg = bytesOf(input);
  const len = msg.length;
  // 덧붙이기: 0x80, 0 들, 비트 길이(64비트 big-endian) → 64바이트 배수
  const total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  const bits = len * 8;
  dv.setUint32(total - 8, Math.floor(bits / 0x100000000));
  dv.setUint32(total - 4, bits >>> 0);

  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let t = 0; t < 16; t++) W[t] = dv.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const a = W[t - 15], b = W[t - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i]);
  return out;
}

/** HMAC-SHA256 (RFC 2104). 문자열은 UTF-8 로 바꿔서 계산 */
export function hmacSha256(key: string | Uint8Array, msg: string | Uint8Array): Uint8Array {
  let k = bytesOf(key);
  if (k.length > 64) k = sha256(k);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const b = i < k.length ? k[i] : 0;
    ipad[i] = b ^ 0x36;
    opad[i] = b ^ 0x5c;
  }
  const m = bytesOf(msg);
  const inner = new Uint8Array(64 + m.length);
  inner.set(ipad);
  inner.set(m, 64);
  const ih = sha256(inner);
  const outer = new Uint8Array(64 + 32);
  outer.set(opad);
  outer.set(ih, 64);
  return sha256(outer);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** base64url (덧붙임 '=' 없음) */
export function b64url(bytes: Uint8Array): string {
  let s = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63];
  }
  return s;
}

/** 16바이트 난수를 base64url 로 (22자) */
export function randomSalt(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return b64url(b);
}

/** 길이가 같으면 내용과 상관없이 같은 시간에 비교 */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * base64url(HMAC-SHA256(key = 비밀 문자열, msg = salt + ":" + 비밀번호))
 *
 * 알고 쓰는 한계: 기록은 비밀 문자열(FEMS_SECRET)을 키로 한 HMAC 한 번뿐이고, 그 비밀 문자열은 PC용 HTML 빌드에도 들어 있음.
 * 그 파일과 _users 기록을 함께 가진 사람은 비밀번호를 빠르게 맞춰 볼 수 있음 (그래서 PW_MIN 6자 + 5분 5번 잠금).
 * PBKDF2 같은 느린 해시는 Cloudflare Workers 무료 요금제의 요청당 CPU 10ms 를 넘기므로 쓰지 않음 (cloudflare/worker.js 도 같은 형식).
 */
export function hashPw(secret: string, salt: string, pw: string): string {
  return b64url(hmacSha256(secret, salt + ":" + pw));
}

/** 저장할 비밀번호 기록: "h1$" + salt + "$" + 해시 */
export function makePwRecord(secret: string, pw: string): string {
  const salt = randomSalt();
  return "h1$" + salt + "$" + hashPw(secret, salt, pw);
}

/** 기록과 비밀번호가 맞는지 (형식이 틀린 기록은 항상 false) */
export function verifyPw(secret: string, record: unknown, pw: string): boolean {
  if (typeof record !== "string") return false;
  const parts = record.split("$");
  if (parts.length !== 3 || parts[0] !== "h1" || !parts[1] || !parts[2]) return false;
  return safeEqual(hashPw(secret, parts[1], pw), parts[2]);
}
