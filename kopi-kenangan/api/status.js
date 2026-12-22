// GET /api/status : status toko terbaru untuk website (dibaca otomatis oleh index.html).
// Isinya dalam format yang sama dengan status.txt. Diisi lewat halaman /admin.html atau bot Telegram.
// 204 = belum pernah diatur (website dianggap TUTUP). 503 = Upstash bermasalah (website memakai status terakhir yang dibacanya).
const store = require('./_status-store');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).end();
  try {
    if (!store.ready()) return res.status(204).end();
    const o = await store.baca();
    if (!o) return res.status(204).end();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).end(store.keTeks(o));
  } catch (e) {
    return res.status(503).end();
  }
};
