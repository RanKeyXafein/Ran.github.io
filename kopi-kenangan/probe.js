// SEMENTARA. Hapus file ini dan env PROBE_TOKEN setelah selesai dipakai.
// Gunanya: mencari alamat endpoint detail produk (opsi Suhu, Susu, Topping) di API.
// Kunci API tetap di server (MENU_API_KEY). Halaman ini hanya bisa dibuka kalau token cocok.

const BASE = 'https://kopsu.app/api/v1';

function cariProduk(node, hasil) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => cariProduk(n, hasil)); return; }
  if (node.id !== undefined && node.has_options === true) hasil.push(node);
  Object.values(node).forEach((n) => cariProduk(n, hasil));
}

async function panggil(path, key) {
  try {
    const r = await fetch(BASE + path, {
      headers: { 'X-API-Key': key },
      signal: AbortSignal.timeout(8000),
    });
    const teks = await r.text();
    return { path, status: r.status, isi: teks.slice(0, 2500) };
  } catch (e) {
    return { path, status: 'gagal', isi: String(e && e.message) };
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  const TOKEN = process.env.PROBE_TOKEN;
  const KEY = process.env.MENU_API_KEY;
  const q = new URL(req.url, 'http://x').searchParams;
  if (req.method !== 'GET' || !TOKEN || q.get('t') !== TOKEN) {
    return res.status(403).end(JSON.stringify({ error: 'ditolak' }));
  }
  if (!KEY) return res.status(500).end(JSON.stringify({ error: 'MENU_API_KEY belum diisi' }));

  // Mode bebas: ?path=/menu/kopken/...
  const bebas = q.get('path');
  if (bebas) {
    if (!/^\/menu\/kopken\/[A-Za-z0-9_.:\/?=&%+-]{1,200}$/.test(bebas) || bebas.includes('..')) {
      return res.status(403).end(JSON.stringify({ error: 'path ditolak' }));
    }
    return res.status(200).end(JSON.stringify(await panggil(bebas, KEY), null, 2));
  }

  // Mode otomatis: ?outlet=ID
  const oid = q.get('outlet') || '';
  if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(oid)) {
    return res.status(400).end(JSON.stringify({ error: 'isi ?outlet=ID_OUTLET' }));
  }
  const menu = await panggil('/menu/kopken/outlets/' + oid, KEY);
  let data = null;
  try { data = JSON.parse(menu.isi.length >= 2500 ? await (await fetch(BASE + '/menu/kopken/outlets/' + oid, { headers: { 'X-API-Key': KEY } })).text() : menu.isi); } catch { /* biarin */ }
  const dapat = [];
  cariProduk(data, dapat);
  const contoh = dapat.find((p) => /latte|americano/i.test(p.name || '')) || dapat[0];
  if (!contoh) {
    return res.status(200).end(JSON.stringify({ catatan: 'tidak ada produk has_options=true', menu }, null, 2));
  }
  const pid = encodeURIComponent(contoh.id);
  const kandidat = [
    '/menu/kopken/products/' + pid,
    '/menu/kopken/outlets/' + oid + '/products/' + pid,
    '/menu/kopken/outlets/' + oid + '/menu/' + pid,
    '/menu/kopken/products/' + pid + '/options',
    '/menu/kopken/outlets/' + oid + '/products/' + pid + '/options',
  ];
  const hasil = [];
  for (const p of kandidat) hasil.push(await panggil(p, KEY));
  return res.status(200).end(JSON.stringify({ produk_contoh: { id: contoh.id, name: contoh.name }, hasil }, null, 2));
};
