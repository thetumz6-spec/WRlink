// สคริปต์ทดสอบ API อย่างรวดเร็ว (ใช้เซิร์ฟเวอร์ที่รันอยู่ที่ 127.0.0.1:3003)
// ใช้: node scripts/api-smoke.mjs
const BASE = 'http://127.0.0.1:3003';

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'admin123' })
}).then((r) => r.json());
if (login.status !== 'success') { console.log('LOGIN FAILED', login); process.exit(1); }
const auth = { Authorization: `Bearer ${login.data.token}` };

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { headers: auth });
  return res.json();
}

const lots = await get('/api/settings/lots');
console.log('lots:', JSON.stringify(lots.data.map((l) => ({ lot: l.lot_number, exp: l.expiry_date, days: l.days_to_expiry, status: l.computed_status, targets: l.target_count }))));

const options = await get('/api/settings/options');
console.log('options:', Object.keys(options.data).join(','), '| instruments:', options.data.instruments.length, '| lots:', options.data.lots.length, '| tests:', options.data.tests.length);

const materials = await get('/api/settings/materials');
console.log('materials:', JSON.stringify(materials.data));

const results = await get('/api/qc/results?instrument=P07624&test=pH&level=1');
console.log('results meta:', JSON.stringify(results.meta), '| rows:', results.data.length);

const summary = await get('/api/qc/summary?instrument=P07624&level=1');
console.log('summary pH:', JSON.stringify(summary.data.find((d) => d.test === 'pH')));

const detail = await get('/api/qc/detail?instrument=P07624&test=pH&level=1');
console.log('detail:', JSON.stringify({ quoted: detail.data.quoted, calculated: detail.data.calculated, sigma: detail.data.sigma, flagged: detail.data.series.filter((s) => s.flags.length).length, n: detail.data.series.length }));

// review flow
const reviewTarget = results.data.find((row) => row.evalStatus === 'pending');
if (reviewTarget) {
  const reviewed = await fetch(`${BASE}/api/qc/review`, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: reviewTarget.id, evalStatus: 'accepted', comment: 'ทดสอบ accept ด้วยผู้ดูแล' })
  }).then((r) => r.json());
  console.log('review:', JSON.stringify(reviewed));
  const after = await get(`/api/qc/results?instrument=P07624&test=pH&level=1`);
  const row = after.data.find((r) => r.id === reviewTarget.id);
  console.log('after review:', row.evalStatus, '|', row.comment, '|', row.reviewer);
}

// viewer ต้อง write ไม่ได้
const viewerLogin = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'viewer', password: 'view123' })
}).then((r) => r.json());
const denied = await fetch(`${BASE}/api/qc/review`, {
  method: 'POST', headers: { Authorization: `Bearer ${viewerLogin.data.token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 1, evalStatus: 'accepted' })
});
console.log('viewer write denied:', denied.status === 403);

// 401 กรณีไม่มี token
const noAuth = await fetch(`${BASE}/api/qc/results`);
console.log('no-token 401:', noAuth.status === 401);
