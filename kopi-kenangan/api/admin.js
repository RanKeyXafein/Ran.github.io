// POST /api/admin : dipakai halaman admin.html untuk membaca dan mengubah status toko.
// Env: ADMIN_PASSWORD (kata sandi admin) + penyimpanan Upstash (KV_REST_API_URL / KV_REST_API_TOKEN).
const crypto = require('crypto');
const store = require('./_status-store');

const DEF = {
  status: 'tutup',
  judul: 'Bluckeys belum buka',
  pesan: 'Order belum dibuka.\nPantau Channel Promo ya, nanti kami kabari kalau sudah buka.',
  pengumuman: '',
};
const MAX = 600, BATAS_GAGAL = 8, JEDA_DETIK = 900;

function sama(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
const teks = (v, maks) => String(v == null ? '' : v).replace(/\r/g, '').slice(0, maks);

async function awal() { return { ...DEF }; }

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const kirim = (code, obj) => res.status(code).end(JSON.stringify(obj));
  if (req.method !== 'POST') return kirim(405, { error: 'metode' });
  const PASS = process.env.ADMIN_PASSWORD;
  if (!PASS) return kirim(500, { error: 'ADMIN_PASSWORD belum diisi di Vercel' });
  if (!store.ready()) return kirim(500, { error: 'Upstash belum tersambung di Vercel' });

  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const ip = String((req.headers['x-forwarded-for'] || '').split(',')[0] || 'x').trim().replace(/[^0-9a-fA-F:.]/g, '').slice(0, 45) || 'x';
  const kunci = 'bluckeys:gagal:' + ip;

  try {
    const gagal = Number(await store.cmd(['GET', kunci])) || 0;
    if (gagal >= BATAS_GAGAL) return kirim(429, { error: 'Terlalu banyak percobaan. Coba lagi sekitar 15 menit.' });
    if (!sama(b.password || '', PASS)) {
      const n = await store.cmd(['INCR', kunci]);
      if (n === 1) await store.cmd(['EXPIRE', kunci, String(JEDA_DETIK)]);
      return kirim(401, { error: 'Kata sandi salah.' });
    }
    if (gagal) await store.cmd(['DEL', kunci]);

    const aksi = b.aksi;
    if (aksi === 'baca') {
      const o = await store.baca();
      return kirim(200, { data: o || (await awal()), dariRedis: !!o });
    }
    if (aksi === 'simpan') {
      const d = b.data || {};
      const o = {
        status: d.status === 'buka' ? 'buka' : 'tutup',
        judul: teks(d.judul, 120) || DEF.judul,
        pesan: teks(d.pesan, MAX) || DEF.pesan,
        pengumuman: teks(d.pengumuman, MAX).trim(),
      };
      await store.tulis(o);
      return kirim(200, { data: o, dariRedis: true });
    }
    if (aksi === 'reset') {
      await store.hapus();
      return kirim(200, { data: await awal(), dariRedis: false });
    }
    return kirim(400, { error: 'aksi tidak dikenal' });
  } catch (e) {
    return kirim(500, { error: 'Gagal menghubungi Upstash. Coba lagi sebentar.' });
  }
};
