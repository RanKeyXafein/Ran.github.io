// Proxy ke API menu. Jalan di server (Vercel Serverless Function), BUKAN di browser.
// Kunci API disimpan di environment variable MENU_API_KEY, jangan ditulis di file ini.

const BASE = 'https://kopsu.app/api/v1';
const TTL = 10 * 60 * 1000; // simpan jawaban 10 menit
const MAX_CACHE = 500;
const simpanan = new Map();

// Aturan 3 dan 4: hanya tiga bentuk alamat yang diteruskan, dan cuma untuk Kopi Kenangan.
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

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET') return res.status(405).json({ error: { code: 'method', message: 'Hanya GET' } });
  if (!asalSendiri(req)) return res.status(403).json({ error: { code: 'ditolak', message: 'Ditolak' } });

  const path = new URL(req.url, 'http://x').searchParams.get('path') || '';
  if (path.includes('..') || !BOLEH.some((r) => r.test(path))) {
    return res.status(403).json({ error: { code: 'ditolak', message: 'Ditolak' } });
  }

  const KEY = process.env.MENU_API_KEY;
  if (!KEY) return res.status(500).json({ error: { code: 'config', message: 'MENU_API_KEY belum diisi' } });

  const ada = simpanan.get(path);
  if (ada && Date.now() - ada.jam < TTL) return res.status(200).json(ada.data);

  try {
    const r = await fetch(BASE + path, {
      headers: { 'X-API-Key': KEY, 'X-Visitor': ipPengunjung(req) },
      signal: AbortSignal.timeout(8000),
    });
    const data = await r.json().catch(() => ({ error: { code: 'bad_json', message: 'Jawaban tidak terbaca' } }));
    if (r.ok) {
      if (simpanan.size >= MAX_CACHE) simpanan.delete(simpanan.keys().next().value);
      simpanan.set(path, { jam: Date.now(), data });
    } else if (r.status === 429) {
      const tunggu = r.headers.get('retry-after');
      if (tunggu) res.setHeader('Retry-After', tunggu);
    }
    return res.status(r.status).json(data);
  } catch {
    return res.status(502).json({ error: { code: 'upstream', message: 'API menu tidak terjangkau' } });
  }
};
