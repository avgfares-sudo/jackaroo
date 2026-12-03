const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');
const E = require('./engine');
const PORT = process.env.PORT || 8080;
const DB = path.join(__dirname, 'data', 'users.json');
let db = { users: {}, sessions: {} };
const DATABASE_URL = process.env.DATABASE_URL || '';
let pgPool = null, pgReady = null;
if (DATABASE_URL) {
  const { Pool } = require('pg');
  pgPool = new Pool({ connectionString: DATABASE_URL.replace(/[?&]channel_binding=require/, ''), ssl: { rejectUnauthorized: false }, max: 3, idleTimeoutMillis: 30000 });
  pgPool.on('error', e => console.error('pg pool error', e.message));
  pgReady = (async () => {
    await pgPool.query('CREATE TABLE IF NOT EXISTS app_state (id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())');
    const r = await pgPool.query("SELECT data FROM app_state WHERE id = 'db'");
    if (r.rows.length) { db = r.rows[0].data; }
    else { await pgPool.query("INSERT INTO app_state (id, data) VALUES ('db', $1) ON CONFLICT (id) DO NOTHING", [JSON.stringify(db)]); }
    console.log('postgres ready: ' + Object.keys(db.users || {}).length + ' users');
  })().catch(e => console.error('db init failed', e.message));
} else {
  try { db = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
}
let pgSaveTimer = null;
function saveDb() {
  if (!pgPool) { try { fs.writeFileSync(DB, JSON.stringify(db)); } catch (e) { console.error('save failed', e.message); } return; }
  clearTimeout(pgSaveTimer);
  pgSaveTimer = setTimeout(() => {
    pgPool.query("INSERT INTO app_state (id, data) VALUES ('db', $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()", [JSON.stringify(db)]).catch(e => console.error('pg save failed', e.message));
  }, 120);
}
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'mohamedabdelrahman12@gmail.com').toLowerCase();
const isAdmin = u => !!(u && (u.admin === true || (ADMIN_EMAIL && String(u.email || '').toLowerCase() === ADMIN_EMAIL)));
function adminState() {
  const users = Object.entries(db.users).map(([email, u]) => ({ email, name: u.name, coins: u.coins == null ? 1000 : u.coins, banned: !!u.banned, admin: isAdmin(u), created: u.created || null, gender: u.gender }));
  users.sort((a, b) => (b.created || 0) - (a.created || 0));
  const roomList = Object.entries(rooms).map(([code, r]) => ({ code, size: r.size, complex: !!r.complex, started: !!r.game, players: r.seats.filter(Boolean).map(s => ({ name: s.name, bot: !!s.bot, online: !!(s.bot || s.ws) })) }));
  return {
    stats: { users: users.length, banned: users.filter(u => u.banned).length, rooms: roomList.length, games: roomList.filter(r => r.started).length, online: roomList.reduce((n, r) => n + r.players.filter(p => p.online && !p.bot).length, 0) },
    users, rooms: roomList, announcement: db.announcement || '', maintenance: !!db.maintenance, adminEmail: ADMIN_EMAIL
  };
}
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const rid = n => crypto.randomBytes(n).toString('hex');
const rooms = {};
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const bad = (res, msg, code = 400) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: msg })); };
const ageOf = b => { const n = new Date(); let a = n.getFullYear() - b.y; if (n.getMonth() + 1 < b.m || (n.getMonth() + 1 === b.m && n.getDate() < b.d)) a--; return a; };
const profile = u => ({ name: u.name, gender: u.gender, age: u.birth ? ageOf(u.birth) : u.age, birth: u.birth || null, color: u.color, email: u.email, coins: u.coins == null ? 1000 : u.coins });
const attempts = {};
function api(req, res) {
  let body = ''; req.on('data', c => { body += c; if (body.length > 5000) req.destroy(); });
  req.on('end', () => {
    let m; try { m = JSON.parse(body || '{}'); } catch { return bad(res, 'bad json'); }
    const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress; attempts[ip] = (attempts[ip] || []).filter(t => Date.now() - t < 60000);
    if (attempts[ip].length > 20) return bad(res, 'محاولات كتير، استنى دقيقة', 429); attempts[ip].push(Date.now());
    const email = String(m.email || '').trim().toLowerCase();
    const ok = o => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/api/signup') {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'الايميل مش مظبوط');
      if (String(m.password || '').length < 6) return bad(res, 'الباسورد لازم 6 حروف على الأقل');
      if (db.users[email]) return bad(res, 'الايميل ده مسجل قبل كده');
      const b = { d: parseInt(m.bd, 10), m: parseInt(m.bm, 10), y: parseInt(m.by, 10) };
      const dt = new Date(b.y, b.m - 1, b.d); if (!(b.y > 1900 && dt.getFullYear() === b.y && dt.getMonth() === b.m - 1 && dt.getDate() === b.d)) return bad(res, 'تاريخ الميلاد مش مظبوط');
      const age = ageOf(b); if (!(age >= 8 && age <= 99)) return bad(res, 'السن لازم يكون من 8 لـ 99');
      const gender = m.gender === 'f' ? 'f' : 'm'; const name = String(m.name || email.split('@')[0]).trim().slice(0, 16) || 'لاعب';
      const salt = rid(8); const colors = ['#ff4d5e', '#3aa0ff', '#2fd37a', '#ffc83d', '#b266ff', '#ff8a3d'];
      db.users[email] = { email, salt, pw: hash(m.password, salt), name, gender, age, birth: b, color: colors[Math.floor(Math.random() * colors.length)], created: Date.now() };
      if (isAdmin({ email })) db.users[email].admin = true;
      const t = rid(24); db.sessions[t] = email; saveDb(); return ok({ session: t, profile: profile(db.users[email]) });
    }
    if (req.url === '/api/login') {
      const u = db.users[email]; if (!u || hash(String(m.password || ''), u.salt) !== u.pw) return bad(res, 'الايميل أو الباسورد غلط', 401);
      if (u.banned) return bad(res, 'الحساب ده موقوف', 403);
      const t = rid(24); db.sessions[t] = email; saveDb(); return ok({ session: t, profile: profile(u) });
    }
    if (req.url === '/api/admin') {
      const s = db.sessions[m.session]; const me = s && db.users[s];
      if (!me) return bad(res, 'سجل دخول تاني', 401);
      if (!isAdmin(me)) return bad(res, 'مش مسموح', 403);
      const act = String(m.action || 'state');
      const tgt = String(m.email || '').trim().toLowerCase();
      if (act === 'state') return ok(adminState());
      if (act === 'ban' || act === 'unban') { const u = db.users[tgt]; if (!u) return bad(res, 'مفيش يوزر كده'); u.banned = act === 'ban'; if (u.banned) for (const [k, v] of Object.entries(db.sessions)) if (v === tgt) delete db.sessions[k]; saveDb(); return ok(adminState()); }
      if (act === 'coins') { const u = db.users[tgt]; if (!u) return bad(res, 'مفيش يوزر كده'); const v = parseInt(m.value, 10); if (!(v >= 0 && v <= 1000000)) return bad(res, 'رقم الكوينز مش مظبوط'); u.coins = v; saveDb(); return ok(adminState()); }
      if (act === 'resetpw') { const u = db.users[tgt]; if (!u) return bad(res, 'مفيش يوزر كده'); const pw = String(m.value || ''); if (pw.length < 6) return bad(res, 'الباسورد لازم 6 حروف على الأقل'); const salt = rid(8); u.salt = salt; u.pw = hash(pw, salt); for (const [k, v] of Object.entries(db.sessions)) if (v === tgt) delete db.sessions[k]; saveDb(); return ok(adminState()); }
      if (act === 'closeRoom') { const c = String(m.code || '').toUpperCase(); const r = rooms[c]; if (!r) return bad(res, 'مفيش روم كده'); r.seats.forEach(s2 => s2 && s2.ws && send(s2.ws, { type: 'error', msg: 'الروم اتقفلت من الإدارة' })); r.seats.forEach(s2 => s2 && s2.ws && s2.ws.close()); delete rooms[c]; return ok(adminState()); }
      if (act === 'deleteUser') { const u = db.users[tgt]; if (!u) return bad(res, 'مفيش يوزر كده'); if (isAdmin(u)) return bad(res, 'مش هينفع تحذف حساب الأدمن'); delete db.users[tgt]; for (const [k, v] of Object.entries(db.sessions)) if (v === tgt) delete db.sessions[k]; saveDb(); return ok(adminState()); }
      if (act === 'announcement') { db.announcement = String(m.value || '').slice(0, 200); saveDb(); return ok(adminState()); }
      if (act === 'maintenance') { db.maintenance = !!m.value; saveDb(); return ok(adminState()); }
      return bad(res, 'action مش معروف');
    }
    if (req.url === '/api/me') { const e = db.sessions[m.session]; if (!e) return bad(res, 'سجل دخول تاني', 401); return ok({ profile: profile(db.users[e]) }); }
    bad(res, 'not found', 404);
  });
}
const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/api/')) return api(req, res);
  if (req.method === 'GET' && req.url === '/api/ann') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ announcement: db.announcement || '', maintenance: !!db.maintenance })); }
  let f = req.url.split('?')[0]; if (f === '/') f = '/index.html';
  const p = path.join(__dirname, 'public', path.normalize(f).replace(/^(\.\.[\/\\])+/, ''));
  fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); return res.end('not found'); } res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(d); });
});
const wss = new WebSocketServer({ server });
const rnd = n => Array.from({ length: n }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');
const send = (ws, o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
const E_seat = (r, i) => r.size === 2 ? [0, 2][i] : i;
function roomInfo(r) {
  return { code: r.code, size: r.size, complex: !!r.complex, started: !!r.game, players: r.seats.map((s, i) => s ? { seat: E_seat(r, i), name: s.name, bot: !!s.bot, online: s.bot || !!s.ws, gender: s.gender, color: s.color } : null) };
}
function broadcast(r) {
  r.seats.forEach((s, i) => {
    if (!s || s.bot || !s.ws) return;
    const seat = E_seat(r, i);
    const msg = { type: 'state', room: roomInfo(r), you: seat, youIdx: i, host: r.host === s.email, deadline: r.deadline, now: Date.now(), auto: !!s.auto };
    if (r.game) { msg.game = E.publicState(r.game, seat); if (r.game.turn === seat && r.game.winner === null) msg.moves = E.legalMoves(r.game, seat).map((m, k) => ({ k, card: m.card, cardName: m.cardName, label: m.label, steps: m.steps })); }
    send(s.ws, msg);
  });
}
const TURN_MS = Number(process.env.TURN_MS) || 15000;
function turnLoop(r) {
  clearTimeout(r.timer); r.deadline = null;
  if (!r.game || r.game.winner !== null) return;
  const g = r.game; const idx = r.seats.findIndex((s, i) => E_seat(r, i) === g.turn); const s = r.seats[idx];
  if (!s) return;
  const act = () => { const bi = E.botChoose(g, g.turn); E.play(g, g.turn, bi === null ? 0 : bi); broadcast(r); turnLoop(r); };
  if (s.bot) { r.timer = setTimeout(act, 1100); return; }
  if (s.auto) { r.deadline = Date.now() + 1500; r.timer = setTimeout(act, 1500); return; } // idle player: auto-play fast until they move
  r.deadline = Date.now() + TURN_MS;
  r.timer = setTimeout(() => { s.misses = (s.misses || 0) + 1; if (s.misses >= 2) s.auto = true; act(); }, TURN_MS + 300);
}
const botLoop = turnLoop;
wss.on('connection', ws => {
  let room = null, me = null;
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'create' || m.type === 'join') {
      const email = db.sessions[m.session]; const u = email && db.users[email];
      if (!u) return send(ws, { type: 'error', msg: 'سجل دخول الأول', auth: true });
      const who = { email, name: u.name, gender: u.gender, color: u.color };
      if (m.type === 'create') {
        const size = m.size === 2 ? 2 : 4; const code = rnd(4);
        room = rooms[code] = { code, size, complex: !!m.complex, seats: Array(size).fill(null), game: null, chat: [], host: email };
        me = { ...who, ws }; room.seats[0] = me; send(ws, { type: 'joined', code }); broadcast(room);
      } else {
        const r = rooms[String(m.code || '').toUpperCase()]; if (!r) return send(ws, { type: 'error', msg: 'الكود غلط' });
        const old = r.seats.findIndex(s => s && s.email === email);
        if (old >= 0) { r.seats[old].ws = ws; me = r.seats[old]; }
        else { if (r.game) return send(ws, { type: 'error', msg: 'اللعبة بدأت' }); const i = r.seats.findIndex(s => !s); if (i < 0) return send(ws, { type: 'error', msg: 'الروم كاملة' }); me = { ...who, ws }; r.seats[i] = me; }
        room = r; send(ws, { type: 'joined', code: r.code }); send(ws, { type: 'chatlog', chat: r.chat }); broadcast(r);
      }
    } else if (!room || !me) return;
    else if (m.type === 'start' && room.host === me.email && !room.game) {
      room.seats = room.seats.map((s, i) => s || { bot: true, name: 'بوت ' + (i + 1), color: '#888', gender: 'm' });
      room.game = E.newGame(room.size, Math.random, room.complex); turnLoop(room); broadcast(room);
    } else if ((m.type === 'move' || m.type === 'burn') && room.game) {
      const seat = E_seat(room, room.seats.indexOf(me));
      const r = E.play(room.game, seat, m.type === 'burn' ? 0 : m.k);
      if (!r.ok) send(ws, { type: 'error', msg: r.error }); else { me.misses = 0; me.auto = false; }
      turnLoop(room); broadcast(room);
    } else if (m.type === 'chat') {
      const line = { name: me.name, text: String(m.text || '').slice(0, 200), seat: E_seat(room, room.seats.indexOf(me)) }; room.chat.push(line); room.chat = room.chat.slice(-50);
      room.seats.forEach(s => s && s.ws && send(s.ws, { type: 'chat', line }));
    } else if (m.type === 'rematch' && room.host === me.email && room.game && room.game.winner !== null) { room.game = E.newGame(room.size, Math.random, room.complex); turnLoop(room); broadcast(room); }
  });
  ws.on('close', () => { if (me) { me.ws = null; if (room) broadcast(room); } });
});
const startServer = () => server.listen(PORT, () => console.log('Jackaroo server on :' + PORT + (pgPool ? ' (postgres)' : ' (file)')));
if (pgReady) pgReady.then(startServer); else startServer();
