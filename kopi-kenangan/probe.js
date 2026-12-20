// SEMENTARA. Hapus file ini dan env PROBE_TOKEN setelah selesai dipakai.
// Gunanya: mencari alamat endpoint detail produk (opsi Suhu, Susu, Topping) di API.
// Kunci API tetap di server (MENU_API_KEY). Halaman ini hanya bisa dibuka kalau token cocok.
//
// Pakai:  /api/probe?t=TOKEN&cari=grand
//         (otomatis ambil outlet pertama yang ketemu, lalu coba beberapa alamat detail produk)

const BASE = 'https://kopsu.app/api/v1';

function cariProduk(node, hasil) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => cariProduk(n, hasil)); return; }
  if (node.id !== undefined && node.has_options === true) hasil.push(node);
  Object.values(node).forEach((n) => cariProduk(n, hasil));
}

function cariId(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const n of node) { const r = cariId(n); if (r) return r; }
    return null;
  }
  if (node.id !== undefined && (node.name || node.address)) return node.id;
  for (const v of Object.values(node)) { const r = cariId(v); if (r) return r; }
  return null;
}

async function panggil(path, key) {
  try {
    const r = await fetch(BASE + path, {
      headers: { 'X-API-Key': key },
      signal: AbortSignal.timeout(8000),
    });
    const teks = await r.text();
    let json = null;
    try { json = JSON.parse(teks); } catch { /* bukan json */ }
    return { path, status: r.status, teks, json };
  } catch (e) {
    return { path, status: 'gagal', teks: String(e && e.message), json: null };
  }
}

const ringkas = (h) => ({ path: h.path, status: h.status, isi: h.teks.slice(0, 2500) });

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const kirim = (kode, obj) => res.status(kode).end(JSON.stringify(obj, null, 2));

  const TOKEN = process.env.PROBE_TOKEN;
  const KEY = process.env.MENU_API_KEY;
  const q = new URL(req.url, 'http://x').searchParams;
  if (req.method !== 'GET' || !TOKEN || q.get('t') !== TOKEN) return kirim(403, { error: 'ditolak' });
  if (!KEY) return kirim(500, { error: 'MENU_API_KEY belum diisi' });

  // Mode bebas: ?path=/menu/kopken/...
  const bebas = q.get('path');
  if (bebas) {
    if (!/^\/menu\/kopken\/[A-Za-z0-9_.:\/?=&%+-]{1,200}$/.test(bebas) || bebas.includes('..')) {
      return kirim(403, { error: 'path ditolak' });
    }
    return kirim(200, ringkas(await panggil(bebas, KEY)));
  }

  // Tentukan outlet: ?outlet=ID atau ?cari=nama
  let oid = q.get('outlet') || '';
  const cari = q.get('cari') || '';
  let pencarian = null;
  if (!oid && cari) {
    if (!/^[A-Za-z0-9 %._~+-]{2,60}$/.test(cari)) return kirim(400, { error: 'kata cari tidak valid' });
    pencarian = await panggil('/menu/kopken/outlets?q=' + encodeURIComponent(cari), KEY);
    oid = String(cariId(pencarian.json) || '');
    if (!oid) return kirim(200, { catatan: 'outlet tidak ketemu', pencarian: ringkas(pencarian) });
  }
  if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(oid)) return kirim(400, { error: 'isi ?cari=nama atau ?outlet=ID' });

  const menu = await panggil('/menu/kopken/outlets/' + oid, KEY);
  const dapat = [];
  cariProduk(menu.json, dapat);
  const contoh = dapat.find((p) => /latte|americano/i.test(p.name || '')) || dapat[0];
  if (!contoh) {
    return kirim(200, { catatan: 'tidak ada produk has_options=true', outlet_id: oid, menu: ringkas(menu) });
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
  for (const p of kandidat) hasil.push(ringkas(await panggil(p, KEY)));
  return kirim(200, { outlet_id: oid, produk_contoh: { id: contoh.id, name: contoh.name }, hasil });
};
