// Penyimpanan status toko di Upstash Redis (lewat REST, tanpa paket tambahan).
// Nama env dari integrasi Vercel: KV_REST_API_URL dan KV_REST_API_TOKEN (cadangan: UPSTASH_REDIS_REST_*).
const URL_ENV = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN_ENV = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const KEY = 'bluckeys:status';

function ready() { return !!(URL_ENV() && TOKEN_ENV()); }

async function cmd(args) {
  const r = await fetch(URL_ENV(), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN_ENV(), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  const j = await r.json();
  if (j.error) throw new Error('redis ' + j.error);
  return j.result;
}

async function baca() {
  if (!ready()) return null;
  const v = await cmd(['GET', KEY]);
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}
async function tulis(obj) { await cmd(['SET', KEY, JSON.stringify(obj)]); }
async function hapus() { await cmd(['DEL', KEY]); }

// Ubah ke format status.txt supaya halaman memakai pembaca yang sama.
const satuBaris = (t) => String(t || '').replace(/\r/g, '').replace(/\n/g, '\\n');
function keTeks(o) {
  return [
    'status = ' + (o.status === 'buka' ? 'buka' : 'tutup'),
    'judul = ' + satuBaris(o.judul),
    'pesan = ' + satuBaris(o.pesan),
    'pengumuman = ' + satuBaris(o.pengumuman),
  ].join('\n') + '\n';
}

module.exports = { ready, baca, tulis, hapus, keTeks, cmd };
