/**
 * Offline 3-Second Android QR Sync Setup for Libroteka
 * Generates a scannable QR Code locally (using vendored qrcode.min.js — token never leaves browser!)
 * containing `#ghsync=<base64url>` so scanning on Android connects GitHub in 1 tap.
 */

let qrScriptPromise = null;

function ensureQrLib() {
  if (typeof window.qrcode === 'function') return Promise.resolve(window.qrcode);
  if (qrScriptPromise) return qrScriptPromise;
  qrScriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = './vendor/qrcode.min.js';
    s.onload = () => resolve(window.qrcode);
    s.onerror = () => reject(new Error('Nuk u ngarkua moduli QR.'));
    document.head.appendChild(s);
  });
  return qrScriptPromise;
}

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64u) {
  let b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodeGithubConfigCode(gh) {
  const payload = JSON.stringify({
    o: (gh.owner || '').trim(),
    r: (gh.repo || '').trim(),
    b: (gh.branch || 'main').trim() || 'main',
    t: (gh.token || '').trim(),
  });
  return toBase64Url(payload);
}

export function decodeGithubConfigCode(code) {
  try {
    const clean = (code || '').trim().replace(/^.*#ghsync=/i, '');
    const parsed = JSON.parse(fromBase64Url(clean));
    if (!parsed?.o || !parsed?.r || !parsed?.t) return null;
    return {
      owner: parsed.o,
      repo: parsed.r,
      branch: parsed.b || 'main',
      token: parsed.t,
      autoSync: true,
    };
  } catch {
    return null;
  }
}

export function buildAndroidSyncUrl(gh) {
  const code = encodeGithubConfigCode(gh);
  const baseUrl = `${location.origin}${location.pathname}`;
  return { url: `${baseUrl}#ghsync=${code}`, code };
}

/**
 * Draw crisp QR code for `text` onto `canvas`.
 */
export async function renderQrToCanvas(canvas, text) {
  const qrcodeFactory = await ensureQrLib();
  // typeNumber 0 auto-selects smallest QR version that fits the payload
  const qr = qrcodeFactory(0, 'M');
  qr.addData(text);
  qr.make();

  const count = qr.getModuleCount();
  const quiet = 4;
  const scale = Math.max(4, Math.floor(280 / (count + quiet * 2)));
  const size = (count + quiet * 2) * scale;

  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = '#141210';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) {
        ctx.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale);
      }
    }
  }
}

/**
 * Check if current URL hash contains `#ghsync=...` (opened by scanning QR on Android!).
 * Clears the hash immediately from browser history for security.
 */
export function consumeUrlGithubSyncConfig() {
  if (!location.hash || !location.hash.startsWith('#ghsync=')) return null;
  const code = location.hash.slice('#ghsync='.length);
  history.replaceState({}, '', location.pathname + location.search);
  return decodeGithubConfigCode(code);
}
