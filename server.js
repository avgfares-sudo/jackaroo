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
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase(); // set in the host env; never hardcode a personal address here
const isAdmin = u => !!(u && (u.admin === true || (ADMIN_EMAIL && String(u.email || '').toLowerCase() === ADMIN_EMAIL)));
function adminState() {
  const users = Object.entries(db.users).map(([email, u]) => ({ email, name: u.name, coins: u.coins == null ? 1000 : u.coins, gold: goldOf(u), charisma: charismaOf(u), vip: vipTier(u), banned: !!u.banned, admin: isAdmin(u), created: u.created || null, gender: u.gender }));
  users.sort((a, b) => (b.created || 0) - (a.created || 0));
  const roomList = Object.entries(rooms).map(([code, r]) => ({ code, size: r.size, complex: !!r.complex, started: !!r.game, players: r.seats.filter(Boolean).map(s => ({ name: s.name, bot: !!s.bot, online: !!(s.bot || s.ws) })) }));
  return {
    stats: { users: users.length, banned: users.filter(u => u.banned).length, rooms: roomList.length, games: roomList.filter(r => r.started).length, online: roomList.reduce((n, r) => n + r.players.filter(p => p.online && !p.bot).length, 0) },
    users, rooms: roomList, announcement: db.announcement || '', maintenance: !!db.maintenance, adminEmail: ADMIN_EMAIL
  };
}
const GIFTS = { rose: 10, clap: 50, heart: 100, teddy: 250, rocket: 500, crown: 1000 };
const RINGS = { silver: 500, gold: 1500, diamond: 5000 };
const ITEMS = {
  lion_ring:   { slot: 'ring',   name: 'خاتم الأسد',        emoji: '🦁', cls: 'lion' },
  lion_frame:  { slot: 'frame',  name: 'إطار الأسد الناري',  emoji: '🔥', cls: 'lion' },
  lion_throne: { slot: 'throne', name: 'عرش الأسد',         emoji: '👑', cls: 'lion' },
  duck_ring:   { slot: 'ring',   name: 'خاتم بطوط',         emoji: '🦆', cls: 'duck' },
  vip_gold:    { slot: 'frame',  name: 'إطار VIP ذهبي',     emoji: '🏅', cls: 'gold', vip: 6 },
  vip_jewel:   { slot: 'frame',  name: 'إطار VIP مرصع',     emoji: '💎', cls: 'jewel', vip: 11 }
};
const CLANS = [
  { id: 'wild_spades', name: 'WILD SPADES', emoji: '🦁', lvl: 5 },
  { id: 'royal_flush', name: 'ROYAL FLUSH', emoji: '👑', lvl: 4 },
  { id: 'diamond_club', name: 'DIAMOND CLUB', emoji: '💎', lvl: 3 }
];
const equippedOf = u => (u && u.equipped) || {};
const PRICES = { lion_ring: 25000, lion_frame: 60000, lion_throne: 90000, duck_ring: 20000 };
const itemsFor = u => {
  const own = Array.isArray(u && u.items) ? u.items.slice() : [];
  const lvl = vipTier(u).level;
  const auto = ['lion_ring', 'lion_frame', 'lion_throne'].filter(id => isAdmin(u));
  if (lvl >= 6) auto.push('vip_gold');
  if (lvl >= 11) auto.push('vip_jewel');
  for (const id of auto) if (!own.includes(id)) own.push(id);
  return own.filter(id => ITEMS[id]);
};
const momentsOf = u => (Array.isArray(u && u.moments) ? u.moments : []).slice(-12);
const clanOf = u => (u && u.clan && CLANS.some(c => c.id === u.clan)) ? u.clan : null;
const clanBoard = () => CLANS.map(c => ({ ...c, members: Object.values(db.users).filter(u => u.clan === c.id).length }));
const GOLD_RATE = 0.1, DAILY_BONUS = 100, BONUS_GAP = 20 * 3600 * 1000;
const TIERS = [
  { level: 1, kind: 'star', min: 1000 }, { level: 2, kind: 'star', min: 4000 }, { level: 3, kind: 'star', min: 12000 },
  { level: 4, kind: 'diamond', min: 30000 }, { level: 5, kind: 'diamond', min: 80000 }, { level: 6, kind: 'diamond', min: 160000 },
  { level: 7, kind: 'crown', min: 300000 }, { level: 8, kind: 'crown', min: 500000 }, { level: 9, kind: 'crown', min: 1000000 },
  { level: 10, kind: 'crown', min: 2000000 }, { level: 11, kind: 'crown', min: 3500000 }, { level: 12, kind: 'crown', min: 6000000 },
  { level: 13, kind: 'crown', min: 8500000 }, { level: 14, kind: 'crown', min: 12000000 }, { level: 15, kind: 'crown', min: 16000000 }
];
const charismaTier = c => {
  c = c || 0;
  let t = null; for (const x of TIERS) if (c >= x.min) t = x;
  if (!t) return { level: 0, kind: 'none', label: '', icon: '', min: 1000, next: 1000, charisma: c };
  const nx = TIERS.find(x => x.level === t.level + 1);
  return { level: t.level, kind: t.kind, label: t.kind === 'star' ? 'نجمة' : t.kind === 'diamond' ? 'ماسة' : 'تاج', icon: t.kind === 'star' ? '⭐' : t.kind === 'diamond' ? '💎' : '👑', min: t.min, next: nx ? nx.min : null, charisma: c };
};
const VIP_TIERS = [
  { level: 1, min: 1000 }, { level: 2, min: 5000 }, { level: 3, min: 15000 }, { level: 4, min: 50000 }, { level: 5, min: 120000 },
  { level: 6, min: 250000 }, { level: 7, min: 500000 }, { level: 8, min: 900000 }, { level: 9, min: 1500000 }, { level: 10, min: 2500000 },
  { level: 11, min: 4000000 }, { level: 12, min: 6000000 }, { level: 13, min: 9000000 }, { level: 14, min: 13000000 }, { level: 15, min: 20000000 }
];
const chargedOf = u => (u && u.charged != null ? u.charged : 0);
const vipTier = u => {
  const c = chargedOf(u);
  let t = null; for (const x of VIP_TIERS) if (c >= x.min) t = x;
  const style = !t ? 'none' : t.level <= 5 ? 'standard' : t.level <= 10 ? 'gold' : 'lux';
  const nx = t ? VIP_TIERS.find(x => x.level === t.level + 1) : VIP_TIERS[0];
  return { level: t ? t.level : 0, style, glow: c > 0, charged: c, next: nx ? nx.min : null };
};
const coinsOf = u => (u && u.coins != null ? u.coins : 1000);
const goldOf = u => (u && u.gold != null ? u.gold : 0);
const charismaOf = u => (u && u.charisma != null ? u.charisma : 0);
const publicUser = email => {
  const u = db.users[email]; if (!u) return null;
  return { email, name: u.name, gender: u.gender, coins: coinsOf(u), gold: goldOf(u), charisma: charismaOf(u), tier: charismaTier(charismaOf(u)), partner: u.partner || null, ring: u.ring || null, vip: vipTier(u) };
};
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const rid = n => crypto.randomBytes(n).toString('hex');
const rooms = {};
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const bad = (res, msg, code = 400) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: msg })); };
const ageOf = b => { const n = new Date(); let a = n.getFullYear() - b.y; if (n.getMonth() + 1 < b.m || (n.getMonth() + 1 === b.m && n.getDate() < b.d)) a--; return a; };
const friendList = u => Object.entries(u.friends || {}).map(([e, b]) => ({ email: e, name: (db.users[e] || {}).name || e, bond: b }));
const profile = u => ({ name: u.name, gender: u.gender, age: u.birth ? ageOf(u.birth) : u.age, birth: u.birth || null, color: u.color, email: u.email, coins: u.coins == null ? 1000 : u.coins, gold: goldOf(u), charisma: charismaOf(u), tier: charismaTier(charismaOf(u)), partner: u.partner || null, ring: u.ring || null, vip: vipTier(u), friends: friendList(u), couplePoints: u.partner ? ((db.couples || {})[[u.email, u.partner].sort().join('|')] || 0) : 0, items: itemsFor(u).map(id => ({ id, ...ITEMS[id] })), equipped: equippedOf(u), moments: momentsOf(u), clan: clanOf(u), clans: clanBoard(), gifts: (db.giftLog || []).filter(g => g.toEmail === u.email).slice(-6).map(g => ({ gift: g.gift, from: g.from, at: g.at })) });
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
    if (req.url === '/api/bonus') {
      const e2 = db.sessions[m.session]; const u = e2 && db.users[e2];
      if (!u) return bad(res, 'سجل دخول تاني', 401);
      if (u.banned) return bad(res, 'الحساب ده موقوف', 403);
      const now = Date.now(), last = u.lastBonus || 0;
      if (now - last < BONUS_GAP) return ok({ claimed: false, nextIn: BONUS_GAP - (now - last), profile: profile(u) });
      u.lastBonus = now; u.coins = coinsOf(u) + DAILY_BONUS; saveDb();
      return ok({ claimed: true, amount: DAILY_BONUS, profile: profile(u) });
    }
    if (req.url === '/api/gift') {
      const from = db.sessions[m.session]; const su = from && db.users[from];
      if (!su) return bad(res, 'سجل دخول تاني', 401);
      const price = GIFTS[m.gift]; if (!price) return bad(res, 'هدية مش معروفة');
      const to = String(m.to || '').trim().toLowerCase(); const ru = db.users[to];
      if (!ru) return bad(res, 'مفيش لاعب كده');
      if (to === from) return bad(res, 'مش هينفع تبعت هدية لنفسك');
      if (coinsOf(su) < price) return bad(res, 'كوينز مش كفاية');
      const gold = Math.max(1, Math.floor(price * GOLD_RATE));
      su.coins = coinsOf(su) - price;
      ru.gold = goldOf(ru) + gold; ru.charisma = charismaOf(ru) + price;
      const rec = { gift: m.gift, price, gold, from: su.name, fromEmail: from, to: ru.name, toEmail: to, at: Date.now() };
      if (su.friends && su.friends[to] != null) { const add = Math.max(1, Math.round(price / 10)); su.friends[to] = (su.friends[to] || 0) + add; ru.friends = ru.friends || {}; ru.friends[from] = (ru.friends[from] || 0) + add; }
      db.giftLog = (db.giftLog || []).concat([rec]).slice(-300);
      saveDb();
      for (const r of Object.values(rooms)) {
        if (r.seats.some(s2 => s2 && s2.email === from) && r.seats.some(s2 => s2 && s2.email === to)) {
          const seatIdx = r.seats.findIndex(x => x && x.email === to);
          r.seats.forEach(s2 => s2 && s2.ws && send(s2.ws, { type: 'gift', gift: m.gift, fromName: su.name, toName: ru.name, toSeat: seatIdx < 0 ? -1 : E_seat(r, seatIdx), price, gold, tier: charismaTier(charismaOf(ru)) }));
        }
      }
      return ok({ ok: true, price, gold, profile: profile(su), to: publicUser(to) });
    }
    if (req.url === '/api/friend') {
      const from = db.sessions[m.session]; const su = from && db.users[from];
      if (!su) return bad(res, 'سجل دخول تاني', 401);
      const to = String(m.to || '').trim().toLowerCase(); const ru = db.users[to];
      const act = String(m.do || 'request');
      db.friendReq = db.friendReq || {};
      if (act === 'request') {
        if (!ru) return bad(res, 'مفيش لاعب كده');
        if (to === from) return bad(res, 'مش هينفع تضيف نفسك');
        su.friends = su.friends || {}; ru.friends = ru.friends || {};
        if (su.friends[to] != null) return bad(res, 'انتوا اصحاب بالفعل');
        db.friendReq[to] = from; saveDb();
        for (const r of Object.values(rooms)) { if (r.seats.some(s2 => s2 && s2.email === to)) r.seats.forEach(s2 => s2 && s2.ws && send(s2.ws, { type: 'friendOffer', fromName: su.name })); }
        return ok({ ok: true, pending: true, profile: profile(su) });
      }
      if (act === 'accept') {
        const other = db.users[db.friendReq[from] || ''];
        if (!other) return bad(res, 'مفيش طلب صداقة');
        delete db.friendReq[from];
        su.friends = su.friends || {}; other.friends = other.friends || {};
        su.friends[other.email] = su.friends[other.email] || 1; other.friends[from] = other.friends[from] || 1;
        saveDb();
        for (const r of Object.values(rooms)) { if (r.seats.some(s2 => s2 && (s2.email === from || s2.email === other.email))) r.seats.forEach(s2 => s2 && s2.ws && send(s2.ws, { type: 'friendNew', a: su.name, b: other.name })); }
        return ok({ ok: true, profile: profile(su) });
      }
      if (act === 'decline') { delete db.friendReq[from]; saveDb(); return ok({ ok: true, profile: profile(su) }); }
      if (act === 'remove') {
        if (!ru) return bad(res, 'مفيش لاعب كده');
        if (su.friends) delete su.friends[to]; if (ru.friends) delete ru.friends[from]; saveDb();
        return ok({ ok: true, profile: profile(su) });
      }
      return bad(res, 'action مش معروف');
    }
    if (req.url === '/api/ring') {
      const from = db.sessions[m.session]; const su = from && db.users[from];
      if (!su) return bad(res, 'سجل دخول تاني', 401);
      const to = String(m.to || '').trim().toLowerCase(); const ru = db.users[to];
      const act = String(m.do || 'propose');
      if (act === 'propose') {
        const price = RINGS[m.ring]; if (!price) return bad(res, 'خاتم مش معروف');
        if (!ru) return bad(res, 'مفيش لاعب كده');
        if (to === from) return bad(res, 'مش هينفع تخطب لنفسك');
        if (su.partner) return bad(res, 'انت مرتبط بالفعل');
        if (ru.partner) return bad(res, 'اللاعب ده مرتبط بالفعل');
        if (coinsOf(su) < price) return bad(res, 'كوينز مش كفاية');
        su.coins = coinsOf(su) - price;
        db.rings = db.rings || {};
        db.rings[to] = { from, ring: m.ring, price, at: Date.now() };
        saveDb();
        for (const r of Object.values(rooms)) { if (r.seats.some(s2 => s2 && s2.email === to)) r.seats.forEach(s2 => s2 && s2.ws && send(s2.ws, { type: 'ringOffer', fromName: su.name, ring: m.ring })); }
        return ok({ ok: true, pending: true, profile: profile(su) });
      }
      if (act === 'accept') {
        const offer = (db.rings || {})[from]; if (!offer) return bad(res, 'مفيش طلب ارتباط');
        const other = db.users[offer.from]; if (!other) return bad(res, 'مفيش طلب ارتباط');
        delete db.rings[from];
        su.partner = offer.from; su.ring = offer.ring; other.partner = from; other.ring = offer.ring;
        saveDb();
        for (const r of Object.values(rooms)) { if (r.seats.some(s2 => s2 && (s2.email === from || s2.email === offer.from))) r.seats.forEach(s2 => s2 && s2.ws && send(s2.ws, { type: 'couple', a: su.name, b: other.name, ring: offer.ring })); }
        return ok({ ok: true, profile: profile(su) });
      }
      if (act === 'decline') { const offer = (db.rings || {})[from]; if (!offer) return bad(res, 'مفيش طلب ارتباط'); delete db.rings[from]; saveDb(); return ok({ ok: true, profile: profile(su) }); }
      if (act === 'breakup') {
        const p = su.partner; if (!p) return bad(res, 'انت مش مرتبط');
        const other = db.users[p]; su.partner = null; su.ring = null; if (other) { other.partner = null; other.ring = null; }
        saveDb(); return ok({ ok: true, profile: profile(su) });
      }
      return bad(res, 'action مش معروف');
    }
    if (req.url === '/api/bless') {
      const from = db.sessions[m.session]; const su = from && db.users[from];
      if (!su) return bad(res, 'سجل دخول تاني', 401);
      if (!su.partner) return bad(res, 'انت مش مرتبط');
      const pts = Math.max(1, Math.min(1000, parseInt(m.points, 10) || 10));
      if (coinsOf(su) < pts) return bad(res, 'كوينز مش كفاية');
      su.coins = coinsOf(su) - pts;
      const key = [from, su.partner].sort().join('|');
      db.couples = db.couples || {}; db.couples[key] = (db.couples[key] || 0) + pts;
      saveDb();
      return ok({ ok: true, points: db.couples[key], profile: profile(su) });
    }
    if (req.url === '/api/items') {
      const s2 = db.sessions[m.session]; const u = s2 && db.users[s2];
      if (!u) return bad(res, 'سجل دخول تاني', 401);
      const act = String(m.do || 'list'); const id = String(m.item || ''); const it = ITEMS[id];
      const mine = itemsFor(u);
      if (act === 'equip') {
        if (!it || !mine.includes(id)) return bad(res, 'الحاجة دي مش عندك');
        u.equipped = equippedOf(u); u.equipped[it.slot] = id; saveDb();
        return ok({ ok: true, equipped: u.equipped, profile: profile(u) });
      }
      if (act === 'buy') {
        if (!it) return bad(res, 'الحاجة دي مش موجودة');
        if (it.vip) return bad(res, 'الحاجة دي بتيجي مع مستوى VIP');
        if (mine.includes(id)) return bad(res, 'انت عندك الحاجة دي بالفعل');
        const price = PRICES[id] || 0; if (!price) return bad(res, 'مش للبيع');
        if (coinsOf(u) < price) return bad(res, 'كوينز مش كفاية');
        u.coins = coinsOf(u) - price; u.items = itemsFor(u).concat([id]); saveDb();
        return ok({ ok: true, bought: id, price, profile: profile(u) });
      }
      if (act === 'unequip') {
        const slot = it ? it.slot : String(m.slot || '');
        if (!slot) return bad(res, 'slot مش مظبوط');
        u.equipped = equippedOf(u); delete u.equipped[slot]; saveDb();
        return ok({ ok: true, equipped: u.equipped, profile: profile(u) });
      }
      const shop = Object.entries(ITEMS).filter(([i2, t2]) => !t2.vip).map(([i2, t2]) => ({ id: i2, ...t2, price: PRICES[i2] || 0, owned: mine.includes(i2), equipped: equippedOf(u)[t2.slot] === i2 }));
      return ok({ items: mine.map(i => ({ id: i, ...ITEMS[i], equipped: equippedOf(u)[ITEMS[i].slot] === i })), shop, equipped: equippedOf(u), coins: coinsOf(u) });
    }
    if (req.url === '/api/moment') {
      const s2 = db.sessions[m.session]; const u = s2 && db.users[s2];
      if (!u) return bad(res, 'سجل دخول تاني', 401);
      const act = String(m.do || 'list');
      if (act === 'post') {
        const text = String(m.text || '').trim().slice(0, 140);
        if (!text) return bad(res, 'اكتب حاجة الأول');
        u.moments = momentsOf(u).concat([{ t: Date.now(), text }]); saveDb();
        return ok({ ok: true, moments: u.moments, profile: profile(u) });
      }
      if (act === 'del') {
        const i = parseInt(m.i, 10);
        u.moments = momentsOf(u).filter((_, k) => k !== i); saveDb();
        return ok({ ok: true, moments: u.moments, profile: profile(u) });
      }
      return ok({ moments: momentsOf(u) });
    }
    if (req.url === '/api/clan') {
      const s2 = db.sessions[m.session]; const u = s2 && db.users[s2];
      if (!u) return bad(res, 'سجل دخول تاني', 401);
      const act = String(m.do || 'list'); const id = String(m.clan || '');
      if (act === 'join') {
        if (!CLANS.some(c => c.id === id)) return bad(res, 'قبيلة مش موجودة');
        u.clan = id; saveDb();
        return ok({ ok: true, clan: u.clan, clans: clanBoard(), profile: profile(u) });
      }
      if (act === 'leave') { u.clan = null; saveDb(); return ok({ ok: true, clan: null, clans: clanBoard(), profile: profile(u) }); }
      return ok({ clan: clanOf(u), clans: clanBoard() });
    }
    if (req.url === '/api/admin') {
      const s = db.sessions[m.session]; const me = s && db.users[s];
      if (!me) return bad(res, 'سجل دخول تاني', 401);
      if (!isAdmin(me)) return bad(res, 'مش مسموح', 403);
      const act = String(m.action || 'state');
      const tgt = String(m.email || '').trim().toLowerCase();
      if (act === 'state') return ok(adminState());
      if (act === 'ban' || act === 'unban') { const u = db.users[tgt]; if (!u) return bad(res, 'مفيش يوزر كده'); u.banned = act === 'ban'; if (u.banned) for (const [k, v] of Object.entries(db.sessions)) if (v === tgt) delete db.sessions[k]; saveDb(); return ok(adminState()); }
      if (act === 'charge') { const u = db.users[tgt]; if (!u) return bad(res, 'مفيش يوزر كده'); const v = parseInt(m.value, 10); if (!(v > 0 && v <= 100000000)) return bad(res, 'رقم الشحن مش مظبوط'); u.charged = chargedOf(u) + v; u.coins = coinsOf(u) + v; saveDb(); return ok(adminState()); }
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
  return { code: r.code, size: r.size, complex: !!r.complex, started: !!r.game, players: r.seats.map((s, i) => s ? { seat: E_seat(r, i), email: s.email || null, name: s.name, bot: !!s.bot, online: s.bot || !!s.ws, gender: s.gender, color: s.color, charisma: s.email && db.users[s.email] ? charismaOf(db.users[s.email]) : 0, tier: charismaTier(s.email && db.users[s.email] ? charismaOf(db.users[s.email]) : 0), partner: s.email && db.users[s.email] ? (db.users[s.email].partner || null) : null, vip: s.email && db.users[s.email] ? vipTier(db.users[s.email]) : null } : null) };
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
      const who = { email, name: u.name, gender: u.gender, color: u.color, frame: equippedOf(u).frame || null, ring: equippedOf(u).ring || null };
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
      const cu = db.users[me.email]; if (cu) { me.frame = equippedOf(cu).frame || null; me.ring = equippedOf(cu).ring || null; }
      const line = { name: me.name, ring: me.ring || null, frame: me.frame || null, text: String(m.text || '').slice(0, 200), seat: E_seat(room, room.seats.indexOf(me)) }; room.chat.push(line); room.chat = room.chat.slice(-50);
      room.seats.forEach(s => s && s.ws && send(s.ws, { type: 'chat', line }));
    } else if (m.type === 'rematch' && room.host === me.email && room.game && room.game.winner !== null) { room.game = E.newGame(room.size, Math.random, room.complex); turnLoop(room); broadcast(room); }
  });
  ws.on('close', () => { if (me) { me.ws = null; if (room) broadcast(room); } });
});
const startServer = () => server.listen(PORT, () => console.log('Jackaroo server on :' + PORT + (pgPool ? ' (postgres)' : ' (file)')));
if (pgReady) pgReady.then(startServer); else startServer();
