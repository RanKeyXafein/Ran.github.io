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

  // Mode banding: ?banding=1&a=NAMA OUTLET REGULER&b=NAMA OUTLET PREMIUM
  // Menampilkan semua field mentah outlet (siapa tahu ada penanda premium) dan selisih harga menu.
  if (q.get('banding')) {
    const nama = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const ambil = async (kata) => {
      if (!/^[A-Za-z0-9 %._~+-]{2,60}$/.test(kata || '')) return { error: 'nama tidak valid: ' + kata };
      const cari = await panggil('/menu/kopken/outlets?q=' + encodeURIComponent(kata), KEY);
      const daftar = [];
      (function jalan(n) {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(jalan); return; }
        if (n.id !== undefined && (n.name || n.address)) { daftar.push(n); return; }
        Object.values(n).forEach(jalan);
      })(cari.json);
      if (!daftar.length) return { error: 'outlet tidak ketemu', kata };
      const tepat = daftar.find((o) => nama(o.name).includes(nama(kata))) || daftar[0];
      const menu = await panggil('/menu/kopken/outlets/' + encodeURIComponent(tepat.id), KEY);
      const produk = {};
      const meta = {};
      if (menu.json && typeof menu.json === 'object') {
        for (const [k, v] of Object.entries(menu.json)) if (k !== 'groups') meta[k] = v;
        for (const g of menu.json.groups || []) for (const p of g.products || []) produk[p.name] = p.price;
      }
      return { entri_outlet_mentah: tepat, jumlah_hasil_cari: daftar.length, meta_menu: meta, produk };
    };
    const A = await ambil(q.get('a'));
    const B = await ambil(q.get('b'));
    if (A.error || B.error) return kirim(200, { A, B });
    const sama = Object.keys(A.produk).filter((n) => n in B.produk);
    const beda = sama.map((n) => ({ menu: n, reguler: A.produk[n], premium: B.produk[n], selisih: B.produk[n] - A.produk[n] }));
    const sel = beda.map((x) => x.selisih).sort((x, y) => x - y);
    return kirim(200, {
      outlet_reguler: { entri: A.entri_outlet_mentah, meta_menu: A.meta_menu, jumlah_menu: Object.keys(A.produk).length },
      outlet_premium: { entri: B.entri_outlet_mentah, meta_menu: B.meta_menu, jumlah_menu: Object.keys(B.produk).length },
      menu_sama: sama.length,
      harga_beda: beda.filter((x) => x.selisih !== 0).length,
      harga_premium_lebih_mahal: beda.filter((x) => x.selisih > 0).length,
      harga_premium_lebih_murah: beda.filter((x) => x.selisih < 0).length,
      selisih_min: sel[0], selisih_tengah: sel[Math.floor(sel.length / 2)], selisih_max: sel[sel.length - 1],
      contoh: beda.slice(0, 30),
    });
  }

  // Mode size: ?size=1&cari=NAMA OUTLET (atau &outlet=ID). Cek harga Large di API untuk semua minuman satu outlet.
  if (q.get('size')) {
    let id = q.get('outlet') || '';
    if (!id) {
      const kata = q.get('cari') || '';
      if (!/^[A-Za-z0-9 %._~+-]{2,60}$/.test(kata)) return kirim(400, { error: 'isi ?cari=nama atau ?outlet=ID' });
      id = String(cariId((await panggil('/menu/kopken/outlets?q=' + encodeURIComponent(kata), KEY)).json) || '');
    }
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) return kirim(400, { error: 'outlet tidak ketemu' });
    const menu = await panggil('/menu/kopken/outlets/' + id, KEY);
    const semua = [];
    for (const g of (menu.json && menu.json.groups) || []) for (const p of g.products || []) semua.push({ grup: g.name, id: p.id, name: p.name, price: p.price });
    const mirip = semua.filter((p) => /large|jumbo|besar|\bL\b/i.test(p.name)).map((p) => p.name + ' ' + p.price);
    const minum = semua.filter((p) => !/food|toast|bread|cookie|pasta|bake|muffin|donut|croissant|sandwich|merch|bag|roti|choux|cheesy|bagel/i.test(p.grup + ' ' + p.name)).slice(0, 45);
    const hasil = [];
    for (let i = 0; i < minum.length; i += 9) {
      const batch = await Promise.all(minum.slice(i, i + 9).map((p) => panggil('/menu/kopken/outlets/' + id + '/products/' + encodeURIComponent(p.id), KEY)));
      batch.forEach((d, k) => {
        const p = minum[i + k]; const j = d.json || {};
        const sz = ((j.options || []).find((o) => /size|ukuran/i.test(o.name || '')) || {}).choices || [];
        const kunci = Object.keys(j).filter((x) => !['merchant', 'outlet_id', 'id', 'name', 'description', 'price', 'image', 'sold_out', 'has_options', 'options'].includes(x));
        hasil.push({ menu: p.name, harga: j.price, size: sz.map((c) => c.label + ':' + c.extra_price).join(' | ') || '(tidak ada opsi size)', kunci_lain: kunci.join(',') || undefined });
      });
    }
    // cari teks "kantung/kantong/belanja" di SELURUH data menu dan data outlet (bukan hanya nama produk)
    const mentah = JSON.stringify({ outlet: entri, menu: j });
    const potongan = [];
    const re = /kantung|kantong|belanja|takeaway|take away|tote/ig;
    let mm;
    while ((mm = re.exec(mentah)) && potongan.length < 12) potongan.push(mentah.slice(Math.max(0, mm.index - 120), mm.index + 160));
    return kirim(200, {
      teks_kantung_di_data_menu_atau_outlet: potongan.length ? potongan : 'tidak ditemukan',
      ukuran_data_menu: mentah.length,
      outlet_id: id, jumlah_menu: semua.length, dicek: hasil.length,
      menu_bernama_large: mirip,
      large_ada_selisih: hasil.filter((x) => /Large:[1-9]/.test(x.size)).length,
      large_selisih_nol: hasil.filter((x) => /Large:0(\D|$)/.test(x.size)).length,
      tanpa_opsi_size: hasil.filter((x) => x.size.startsWith('(')).length,
      contoh_ada_selisih: hasil.filter((x) => /Large:[1-9]/.test(x.size)).slice(0, 12),
      contoh_selisih_nol: hasil.filter((x) => /Large:0(\D|$)/.test(x.size)).slice(0, 8),
    });
  }

  // Mode tas: ?tas=1&cari=NAMA OUTLET (atau &outlet=ID). Cari tas takeaway / biaya tambahan di menu satu outlet.
  if (q.get('tas')) {
    let id = q.get('outlet') || '';
    let entri = null;
    if (!id) {
      const kata = q.get('cari') || '';
      if (!/^[A-Za-z0-9 %._~+-]{2,60}$/.test(kata)) return kirim(400, { error: 'isi ?cari=nama atau ?outlet=ID' });
      const cari = await panggil('/menu/kopken/outlets?q=' + encodeURIComponent(kata), KEY);
      id = String(cariId(cari.json) || '');
      (function jalan(n) {
        if (entri || !n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(jalan); return; }
        if (String(n.id) === id) { entri = n; return; }
        Object.values(n).forEach(jalan);
      })(cari.json);
    }
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) return kirim(400, { error: 'outlet tidak ketemu' });
    const menu = await panggil('/menu/kopken/outlets/' + id, KEY);
    const j = menu.json || {};
    const meta = {};
    for (const [k, v] of Object.entries(j)) if (k !== 'groups') meta[k] = v;
    const kata = /\btas\b|bag|kantong|kantung|belanja|takeaway|take away|take-away|paper|carrier|packaging|kemasan|plastik|biaya|fee|charge/i;
    const semua = [];
    for (const g of j.groups || []) for (const p of g.products || []) semua.push({ grup: g.name, id: p.id, name: p.name, price: p.price, sold_out: p.sold_out });
    return kirim(200, {
      outlet_id: id,
      entri_outlet_mentah: entri,
      meta_menu: meta,
      daftar_grup: (j.groups || []).map((g) => g.name + ' (' + (g.products || []).length + ')'),
      produk_mirip_tas_atau_biaya: semua.filter((p) => kata.test(p.name) || kata.test(p.grup)),
    });
  }

  // Mode frappe: ?frappe=1&cari=NAMA OUTLET (atau &outlet=ID). Tampilkan opsi mentah beberapa menu Frappe.
  if (q.get('frappe')) {
    let id = q.get('outlet') || '';
    if (!id) {
      const kata = q.get('cari') || '';
      if (!/^[A-Za-z0-9 %._~+-]{2,60}$/.test(kata)) return kirim(400, { error: 'isi ?cari=nama atau ?outlet=ID' });
      id = String(cariId((await panggil('/menu/kopken/outlets?q=' + encodeURIComponent(kata), KEY)).json) || '');
    }
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) return kirim(400, { error: 'outlet tidak ketemu' });
    const menu = await panggil('/menu/kopken/outlets/' + id, KEY);
    const semua = [];
    for (const g of (menu.json && menu.json.groups) || []) for (const p of g.products || []) semua.push({ grup: g.name, id: p.id, name: p.name });
    const frap = semua.filter((p) => /frappe|frappuccino|blend/i.test(p.name + ' ' + p.grup)).slice(0, 5);
    const pembanding = semua.find((p) => /^americano$/i.test(p.name)) || semua.find((p) => /latte/i.test(p.name));
    const daftar = pembanding ? frap.concat([pembanding]) : frap;
    const hasil = await Promise.all(daftar.map((p) => panggil('/menu/kopken/outlets/' + id + '/products/' + encodeURIComponent(p.id), KEY)));
    return kirim(200, {
      outlet_id: id,
      jumlah_menu_frappe_ditemukan: frap.length,
      nama_grup_opsi_per_menu: daftar.map((p, i) => ({ menu: p.name, grup_opsi: ((hasil[i].json && hasil[i].json.options) || []).map((o) => o.name) })),
      opsi_mentah: daftar.map((p, i) => ({ menu: p.name, status: hasil[i].status, options: (hasil[i].json && hasil[i].json.options) || hasil[i].teks.slice(0, 500) })),
    });
  }

  // Mode bebas: ?path=/menu/kopken/... (atau merek lain, mis. ?path=/menu/fore/outlets?q=senayan, atau ?path=/menu untuk daftar merek)
  const bebas = q.get('path');
  if (bebas) {
    if (!/^\/menu(\/[a-z0-9_-]{2,30}(\/[A-Za-z0-9_.:\/?=&%+-]{0,200})?)?$/.test(bebas) || bebas.includes('..')) {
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
