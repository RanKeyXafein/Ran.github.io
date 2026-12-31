// /api/orders : kotak masuk orderan QRIS.
// POST {aksi:"kirim", text, total}  -> dipanggil website saat customer membuka QRIS (publik, dibatasi).
// POST {password, aksi:"daftar"|"tandai"|"hapus"|"kosongkan"} -> dipakai halaman admin.html.
// Env: ADMIN_PASSWORD + Upstash (KV_REST_API_URL / KV_REST_API_TOKEN).
const crypto = require('crypto');
const store = require('./_status-store');

const LIST = 'bluckeys:orders';
const PFX = 'bluckeys:ord:';
const SIMPAN_MAX = 200;          // maksimal orderan yang disimpan di daftar
const UMUR_DETIK = 7 * 24 * 3600; // tiap orderan otomatis terhapus setelah 7 hari
const BATAS_KIRIM = 8, JEDA_KIRIM = 600; // maks 8 kiriman per IP per 10 menit
const BATAS_GAGAL = 8, JEDA_GAGAL = 900;

const sama = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
const ambilIp = (req) =>
  String((req.headers['x-forwarded-for'] || '').split(',')[0] || 'x').trim().replace(/[^0-9a-fA-F:.]/g, '').slice(0, 45) || 'x';

function ambil(text, label) {
  const m = new RegExp('^\\s*' + label + '\\s*:\\s*(.+)$', 'mi').exec(text);
  return m ? m[1].trim().slice(0, 80) : '';
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const kirim = (code, obj) => res.status(code).end(JSON.stringify(obj));
  if (req.method !== 'POST') return kirim(405, { error: 'metode' });
  if (!store.ready()) return kirim(500, { error: 'Upstash belum tersambung di Vercel' });

  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const ip = ambilIp(req);

  try {
    // ---------- dari website (customer) ----------
    if (b.aksi === 'kirim') {
      const text = String(b.text == null ? '' : b.text).replace(/\r/g, '').slice(0, 3000);
      const total = Math.round(Number(b.total) || 0);
      if (text.length < 40 || text.indexOf('JASA ORDER BLUCKEYS') < 0 || total < 1000 || total > 5000000) {
        return kirim(400, { error: 'data tidak valid' });
      }
      const kk = 'bluckeys:kirim:' + ip;
      const n = await store.cmd(['INCR', kk]);
      if (n === 1) await store.cmd(['EXPIRE', kk, String(JEDA_KIRIM)]);
      if (n > BATAS_KIRIM) return kirim(429, { error: 'terlalu sering' });

      // orderan yang sama persis dalam 10 menit tidak dicatat dua kali
      const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 20);
      const baru = await store.cmd(['SET', 'bluckeys:dup:' + hash, '1', 'EX', '600', 'NX']);
      if (!baru) return kirim(200, { ok: true, dobel: true });

      const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
      const o = {
        id, ts: Date.now(), total, text,
        nama: ambil(text, 'Nama').replace(/^[-–—]$/, ''), metode: ambil(text, 'Metode'),
        status: 'baru',
      };
      await store.cmd(['SET', PFX + id, JSON.stringify(o), 'EX', String(UMUR_DETIK)]);
      await store.cmd(['LPUSH', LIST, id]);
      await store.cmd(['LTRIM', LIST, '0', String(SIMPAN_MAX - 1)]);
      return kirim(200, { ok: true });
    }

    // ---------- dari halaman admin ----------
    const PASS = process.env.ADMIN_PASSWORD;
    if (!PASS) return kirim(500, { error: 'ADMIN_PASSWORD belum diisi di Vercel' });
    const kg = 'bluckeys:gagal:' + ip;
    const gagal = Number(await store.cmd(['GET', kg])) || 0;
    if (gagal >= BATAS_GAGAL) return kirim(429, { error: 'Terlalu banyak percobaan. Coba lagi sekitar 15 menit.' });
    if (!sama(b.password || '', PASS)) {
      const n = await store.cmd(['INCR', kg]);
      if (n === 1) await store.cmd(['EXPIRE', kg, String(JEDA_GAGAL)]);
      return kirim(401, { error: 'Kata sandi salah.' });
    }
    if (gagal) await store.cmd(['DEL', kg]);

    const bersih = (s) => String(s || '').replace(/[^a-z0-9]/gi, '').slice(0, 30);

    if (b.aksi === 'daftar') {
      const ids = (await store.cmd(['LRANGE', LIST, '0', String(SIMPAN_MAX - 1)])) || [];
      let data = [];
      if (ids.length) {
        const vals = (await store.cmd(['MGET'].concat(ids.map((i) => PFX + i)))) || [];
        data = vals.map((v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } }).filter(Boolean);
      }
      return kirim(200, { data });
    }
    if (b.aksi === 'tandai') {
      const id = bersih(b.id), st = b.status === 'baru' ? 'baru' : 'selesai';
      const v = await store.cmd(['GET', PFX + id]);
      if (!v) return kirim(404, { error: 'orderan tidak ditemukan' });
      const o = JSON.parse(v); o.status = st;
      await store.cmd(['SET', PFX + id, JSON.stringify(o), 'EX', String(UMUR_DETIK)]);
      return kirim(200, { ok: true });
    }
    if (b.aksi === 'hapus') {
      const id = bersih(b.id);
      await store.cmd(['DEL', PFX + id]);
      await store.cmd(['LREM', LIST, '0', id]);
      return kirim(200, { ok: true });
    }
    if (b.aksi === 'kosongkan') {
      const ids = (await store.cmd(['LRANGE', LIST, '0', '-1'])) || [];
      if (ids.length) await store.cmd(['DEL'].concat(ids.map((i) => PFX + i)));
      await store.cmd(['DEL', LIST]);
      return kirim(200, { ok: true });
    }
    return kirim(400, { error: 'aksi tidak dikenal' });
  } catch (e) {
    return kirim(500, { error: 'Gagal menghubungi Upstash. Coba lagi sebentar.' });
  }
};
