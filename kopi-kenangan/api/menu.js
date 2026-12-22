// Proxy ke API menu. Jalan di server (Vercel Serverless Function), BUKAN di browser.
// Kunci API disimpan di environment variable MENU_API_KEY, jangan ditulis di file ini.
//
// Hemat kuota (sesuai panduan API):
//  - Cache bersama di Upstash (dipakai semua instance), plus cache kecil di memori instance.
//  - Masa simpan: cari outlet 60 detik, menu outlet 5 menit, detail produk 2 menit. Error tidak disimpan.
//  - Permintaan identik yang sedang berjalan digabung jadi satu panggilan ke API (dalam satu instance
//    lewat promise, antar-instance lewat kunci sementara di Upstash).
//  - Pembatas laju per pengunjung (di memori instance) sebagai tambahan dari batas di sisi API.
// Kalau Upstash belum tersambung atau gagal, proxy tetap jalan memakai cache memori saja.

const crypto = require('crypto');

const BASE = 'https://kopsu.app/api/v1';
const TTL = { cari: 60, menu: 300, produk: 120 };      // detik
const MAX_MEM = 200;
const LOCK_DETIK = 12;
const TUNGGU_MAKS_MS = 4000;                           // pengikut menunggu pemegang kunci
const BATAS_PER_MENIT = 90;                            // per pengunjung, per instance
const SIMPANAN = new Map();                            // cache memori: path -> { data, until }
const BERJALAN = new Map();                            // permintaan yang sedang jalan: path -> promise
const LAJU = new Map();                                // ip -> { mulai, n }

// Hanya tiga bentuk alamat yang diteruskan, dan cuma untuk Kopi Kenangan.
// Tidak ada jalan buat minta semua outlet atau semua menu sekaligus.
const BOLEH = [
  /^\/menu\/kopken\/outlets\?q=[A-Za-z0-9%._~+-]{2,90}$/, // cari outlet, q wajib
  /^\/menu\/kopken\/outlets\/[A-Za-z0-9_.:-]{1,64}$/,     // menu satu outlet
  /^\/menu\/kopken\/outlets\/[A-Za-z0-9_.:-]{1,64}\/products\/[A-Za-z0-9_.:-]{1,64}$/, // opsi satu produk di satu outlet
];

function asalSendiri(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin';
  // Browser lama tidak kirim Sec-Fetch-Site, cek Referer.
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  const ref = req.headers.referer || '';
  try {
    return !!host && new URL(ref).host === host;
  } catch {
    return false;
  }
}

function ipPengunjung(req) {
  // Pakai header yang dipasang hosting, bukan x-forwarded-for mentah.
  return req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || '';
}

// Rapikan pencarian supaya "Tebet", "tebet " dan "TEBET" memakai satu cache.
function rapikan(path) {
  const m = path.match(/^(\/menu\/kopken\/outlets)\?q=(.+)$/);
  if (!m) return path;
  let q;
  try { q = decodeURIComponent(m[2]); } catch { return null; }
  q = q.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40);
  if (q.length < 2) return null;
  return m[1] + '?q=' + encodeURIComponent(q).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

const ttlDetik = (path) => (path.includes('/products/') ? TTL.produk : path.includes('?q=') ? TTL.cari : TTL.menu);

// ---------- Upstash (opsional, semua gagal = diabaikan) ----------
// redis() mengembalikan undefined kalau Upstash tidak tersambung / gagal, null kalau perintah sukses tapi kosong.
const REDIS_URL = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const REDIS_TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
async function redis(cmd) {
  if (!REDIS_URL() || !REDIS_TOKEN()) return undefined;
  try {
    const r = await fetch(REDIS_URL(), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + REDIS_TOKEN(), 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd),
      signal: AbortSignal.timeout(1500),
    });
    if (!r.ok) return undefined;
    const j = await r.json();
    return j.error ? undefined : j.result;
  } catch {
    return undefined;
  }
}
const kunciCache = (path) => 'bluckeys:menu:' + path;       // tidak berisi API key, IP, atau header kuota
const kunciLock = (path) => 'bluckeys:menu-lock:' + path;

function simpanMemori(path, data, detik) {
  if (SIMPANAN.size >= MAX_MEM) SIMPANAN.delete(SIMPANAN.keys().next().value);
  SIMPANAN.set(path, { data, until: Date.now() + detik * 1000 });
}
function bacaMemori(path) {
  const h = SIMPANAN.get(path);
  if (!h) return null;
  if (h.until > Date.now()) return h.data;
  SIMPANAN.delete(path);
  return null;
}
async function bacaBersama(path) {
  const v = await redis(['GET', kunciCache(path)]);
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

async function panggilApi(path, ip, timeoutMs) {
  const r = await fetch(BASE + path, {
    headers: { 'X-API-Key': process.env.MENU_API_KEY, 'X-Visitor': ip },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await r.json().catch(() => ({ error: { code: 'bad_json', message: 'Jawaban tidak terbaca' } }));
  return { status: r.status, data, retry: r.headers.get('retry-after') };
}

async function muatBaru(path, ip) {
  // Coba jadi pemegang kunci supaya instance lain tidak ikut memanggil API untuk alamat yang sama.
  const lock = await redis(['SET', kunciLock(path), '1', 'NX', 'EX', String(LOCK_DETIK)]);
  const punyaLock = lock === 'OK';
  if (lock === null) {   // null = kunci sudah dipegang instance lain; undefined = Upstash tidak tersedia, langsung panggil API
    const batas = Date.now() + TUNGGU_MAKS_MS;
    while (Date.now() < batas) {
      await new Promise((r) => setTimeout(r, 300));
      const hit = await bacaBersama(path);
      if (hit) { simpanMemori(path, hit, ttlDetik(path)); return { status: 200, data: hit, retry: null, asal: 'BERSAMA-TUNGGU' }; }
      if ((await redis(['EXISTS', kunciLock(path)])) !== 1) break; // pemegang kunci selesai atau gagal
    }
  }
  try {
    const hasil = await panggilApi(path, ip, punyaLock ? 7000 : 5500);
    if (hasil.status === 200) {
      const detik = ttlDetik(path);
      simpanMemori(path, hasil.data, detik);
      await redis(['SET', kunciCache(path), JSON.stringify(hasil.data), 'EX', String(detik)]);
    }
    return { ...hasil, asal: 'API' };
  } finally {
    if (punyaLock) await redis(['DEL', kunciLock(path)]);
  }
}

function terlaluBanyak(ip) {
  if (!ip) return false;
  const skrg = Date.now();
  const e = LAJU.get(ip);
  if (!e || skrg - e.mulai > 60000) {
    if (LAJU.size > 5000) LAJU.clear();
    LAJU.set(ip, { mulai: skrg, n: 1 });
    return false;
  }
  e.n++;
  return e.n > BATAS_PER_MENIT;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET') return res.status(405).json({ error: { code: 'method', message: 'Hanya GET' } });
  if (!asalSendiri(req)) return res.status(403).json({ error: { code: 'ditolak', message: 'Ditolak' } });

  const mentah = new URL(req.url, 'http://x').searchParams.get('path') || '';
  if (mentah.length > 300 || mentah.includes('..') || !BOLEH.some((r) => r.test(mentah))) {
    return res.status(403).json({ error: { code: 'ditolak', message: 'Ditolak' } });
  }
  const path = rapikan(mentah);
  if (!path) return res.status(403).json({ error: { code: 'ditolak', message: 'Ditolak' } });

  const ip = ipPengunjung(req);
  if (terlaluBanyak(ip)) {
    res.setHeader('Retry-After', '20');
    return res.status(429).json({ error: { code: 'visitor_limited', message: 'Terlalu banyak permintaan, coba sebentar lagi.' } });
  }

  if (!process.env.MENU_API_KEY) return res.status(500).json({ error: { code: 'config', message: 'MENU_API_KEY belum diisi' } });

  // 1) cache memori instance, 2) cache bersama Upstash
  const mem = bacaMemori(path);
  if (mem) { res.setHeader('X-Cache', 'MEMORI'); return res.status(200).json(mem); }
  const bersama = await bacaBersama(path);
  if (bersama) { simpanMemori(path, bersama, ttlDetik(path)); res.setHeader('X-Cache', 'BERSAMA'); return res.status(200).json(bersama); }

  // 3) gabungkan permintaan identik yang sedang berjalan di instance ini
  let janji = BERJALAN.get(path);
  if (!janji) {
    janji = muatBaru(path, ip).finally(() => BERJALAN.delete(path));
    BERJALAN.set(path, janji);
  }
  try {
    const { status, data, retry, asal } = await janji;
    if (retry) res.setHeader('Retry-After', retry);
    res.setHeader('X-Cache', asal === 'API' ? 'MISS' : 'BERSAMA');
    return res.status(status).json(data);
  } catch {
    return res.status(502).json({ error: { code: 'upstream', message: 'API menu tidak terjangkau' } });
  }
};
