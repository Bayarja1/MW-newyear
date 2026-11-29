import sharp from "sharp";
// Regression tests for the audit findings and administrator workflows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createApp, hashPassword } from '../server/app.mjs';

const password = 'audit-password-2026';
const hash = await hashPassword(password);
const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
const facts = JSON.stringify(['First valid fact', 'Second valid fact']);

async function fixture(t, count = 8, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dogdlol-audit-'));
  let clock = Date.parse('2026-12-14T10:00:00+08:00');
  const app = createApp({ dataDir: dir, now: () => clock, ...options });
  const { run, one, all } = app.store;
  run("INSERT INTO users(id,username,name,role,password) VALUES('admin','organizer','Organizer','admin',?)", hash);
  for (let i = 0; i < count; i++) {
    run("INSERT INTO users(id,username,name,role,password,facts) VALUES(?,?,?,'employee',?,?)", 'u' + i, 'person' + i, 'Person ' + i, hash, facts);
    run('INSERT INTO gifts(id,label,clue,second_clue) VALUES(?,?,?,?)', 'g' + i, 'Gift ' + i, 'First clue', 'Second clue');
  }
  run("UPDATE users SET childhood_photo=? WHERE role='employee'", png);
  run("UPDATE users SET branch='ub' WHERE role='employee'");
  run("UPDATE gifts SET branch='ub'");
  const cookies = new Map();
  for (const id of ['admin', ...Array.from({ length: count }, (_, i) => 'u' + i)]) {
    const token = randomBytes(32).toString('hex');
    run('INSERT INTO sessions VALUES(?,?,?)', createHash('sha256').update(token).digest('hex'), id, clock + 12 * 3600000);
    cookies.set(id, 'dogdlol_session=' + token);
  }
  await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', resolve); });
  const base = 'http://127.0.0.1:' + app.server.address().port;
  async function request(path, method = 'GET', data, who = 'admin', extra = {}) {
    if (method === 'POST' && ['/api/quiz/join','/api/quiz/answer','/api/admin/quiz/control'].includes(path) && data) {
      const q = one('SELECT round_id,version FROM quiz WHERE id=1');
      data = { roundId: q.round_id, version: q.version, ...data, ...(data.choice !== undefined ? { choices: [data.choice] } : {}) };
    }
    if (method === 'POST' && ['/api/admin/gifts','/api/admin/employees'].includes(path) && data) data = { branch: 'ub', ...data };
    const response = await fetch(base + path, {
      method,
      headers: { cookie: cookies.get(who) || '', 'X-Requested-With': 'Dogdlol', 'Content-Type': Buffer.isBuffer(data) ? 'image/png' : 'application/json', ...extra },
      body: data === undefined ? undefined : Buffer.isBuffer(data) ? data : JSON.stringify(data),
    });
    const raw = await response.text();
    let body = raw;
    try { body = JSON.parse(raw); } catch {}
    return { status: response.status, body, headers: response.headers };
  }
  async function ok(path, method = 'GET', data, who = 'admin') {
    const r = await request('/api' + path, method, data, who);
    assert.ok(r.status >= 200 && r.status < 300, JSON.stringify(r.body));
    return r.body;
  }
  async function open(task) { return ok('/admin/tasks', 'PUT', { task, open: true }); }
  async function prepare() { return ok('/admin/prepare', 'POST', {}); }
  async function quiz() {
    await prepare(); await open('quiz');
    for (let i = 0; i < 10; i++) await ok('/admin/questions', 'POST', {
      question: 'Question ' + i, answers: ['One', 'Two', 'Three', 'Four'], correct: 0,
      explanation: '', category: i < 5 ? 'newyear' : 'company', seconds: 10,
    });
    await ok('/quiz/join', 'POST', {}, 'u0');
    await ok('/quiz/join', 'POST', {}, 'u1');
    await ok('/admin/quiz/control', 'POST', { action: 'start' });
    clock += 3000;
  }
  async function close() {
    await new Promise(resolve => { app.server.close(resolve); app.server.closeAllConnections(); });
    app.store.db.close();
  }
  let closed = false;
  t.after(async () => { if (!closed) await close(); rmSync(dir, { recursive: true, force: true }); });
  // Send partial bodies to deterministically exercise state changes during uploads.
  async function slow(path, data, who = 'admin', method = 'POST') {
    if (['/quiz/answer','/admin/quiz/control'].includes(path)) {
      const q = one('SELECT round_id,version FROM quiz WHERE id=1');
      data = { roundId: q.round_id, version: q.version, ...data, ...(data.choice !== undefined ? { choices: [data.choice] } : {}) };
    }
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
    let resolve;
    const done = new Promise(r => { resolve = r; });
    const req = httpRequest(base + '/api' + path, {
      method, headers: { cookie: cookies.get(who), 'X-Requested-With': 'Dogdlol', 'Content-Type': Buffer.isBuffer(data) ? 'image/png' : 'application/json', 'Content-Length': bytes.length },
    }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() })); });
    req.on('error', e => resolve({ status: 0, body: e.message }));
    const arrived = new Promise(resolve => app.server.once('request', resolve));
    req.write(bytes.subarray(0, 1));
    await arrived;
    await new Promise(resolve => setImmediate(resolve));
    return { finish: () => { req.end(bytes.subarray(1)); return done; } };
  }
  return { app, dir, run, one, all, cookies, request, ok, open, prepare, quiz, slow,
    advance(ms) { clock += ms; },
    async restart() { await close(); closed = true; const next = createApp({ dataDir: dir, now: () => clock }); t.after(() => next.store.db.close()); return next; },
  };
}

test('audit: anonymous users cannot read state, leaderboard, photos or admin data', async t => {
  const f = await fixture(t);
  for (const path of ['/state', '/leaderboard', '/gifts/g0/photo', '/admin/data']) assert.equal((await f.request('/api' + path, 'GET', undefined, 'anonymous')).status, 401);
});
test('audit: employee cannot invoke any admin mutation or participate as admin', async t => {
  const f = await fixture(t);
  for (const [path, method] of [['employees','POST'], ['prepare','POST'], ['tasks','PUT'], ['gifts','POST'], ['questions','POST'], ['quiz/control','POST']]) assert.equal((await f.request('/api/admin/' + path, method, {}, 'u0')).status, 403);
  for (const path of ['/letters', '/letters/draft']) assert.equal((await f.request('/api' + path, path.endsWith('draft') ? 'PUT' : 'POST', {})).status, 410);
});
test('audit: origin and custom-header protection rejects cross-site mutations', async t => {
  const f = await fixture(t, 8, { origin: 'https://party.example' });
  assert.equal((await f.request('/api/auth/logout', 'POST', {}, 'u0', { Origin: 'https://other.example' })).status, 403);
  assert.equal((await f.request('/api/auth/logout', 'POST', {}, 'u0', { 'X-Requested-With': '' })).status, 403);
  assert.equal((await f.request('/api/auth/logout', 'POST', {}, 'u0', { Origin: 'https://party.example' })).status, 200);
});
test('audit: production login creates a secure cookie and rejects disabled accounts', async t => {
  const f = await fixture(t, 8, { secure: true });
  const login = await f.request('/api/auth/login', 'POST', { username: 'PERSON0', password }, 'anonymous');
  assert.equal(login.status, 200);
  for (const flag of ['HttpOnly', 'SameSite=Strict', 'Secure']) assert.ok(login.headers.get('set-cookie').includes(flag));
  f.run("UPDATE users SET active=0 WHERE id='u0'");
  assert.equal((await f.request('/api/state', 'GET', undefined, 'u0')).status, 401);
  assert.equal((await f.request('/api/auth/login', 'POST', { username: 'person0', password }, 'anonymous')).status, 401);
});
test('audit: session expires exactly after twelve hours', async t => {
  const f = await fixture(t); f.advance(12 * 3600000 - 1);
  assert.equal((await f.request('/api/state', 'GET', undefined, 'u0')).status, 200);
  f.advance(1); assert.equal((await f.request('/api/state', 'GET', undefined, 'u0')).status, 401);
});
test('audit: password change revokes other sessions and preserves current session', async t => {
  const f = await fixture(t);
  const login = await f.request('/api/auth/login', 'POST', { username: 'person0', password });
  const old = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await f.request('/api/auth/password', 'POST', { current: 'incorrect', password: 'changed-password-2026' }, 'u0')).status, 400);
  await f.ok('/auth/password', 'POST', { current: password, password: 'changed-password-2026' }, 'u0');
  assert.equal((await f.request('/api/state', 'GET', undefined, 'u0')).status, 200);
  assert.equal((await f.request('/api/state', 'GET', undefined, 'anonymous', { cookie: old })).status, 401);
  assert.equal((await f.request('/api/auth/login', 'POST', { username: 'person0', password })).status, 401);
  assert.equal((await f.request('/api/auth/login', 'POST', { username: 'person0', password: 'changed-password-2026' })).status, 200);
});
test('audit: admin password reset invalidates employee sessions', async t => {
  const f = await fixture(t); await f.ok('/admin/employees/u0/password', 'POST', { password: 'reset-password-2026' });
  assert.equal((await f.request('/api/state', 'GET', undefined, 'u0')).status, 401);
  assert.equal((await f.request('/api/admin/employees/admin/password', 'POST', { password: 'reset-password-2026' })).status, 404);
});
test('audit: sequential wrong logins are blocked then allowed after fifteen minutes', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 8; i++) assert.equal((await f.request('/api/auth/login', 'POST', { username: 'person0', password: 'incorrect' })).status, 401);
  assert.equal((await f.request('/api/auth/login', 'POST', { username: 'person0', password })).status, 429);
  f.advance(900000); assert.equal((await f.request('/api/auth/login', 'POST', { username: 'person0', password })).status, 200);
});
test('audit: parallel wrong logins cannot bypass the eight-attempt lockout', async t => {
  const f = await fixture(t);
  await Promise.all(Array.from({ length: 12 }, () => f.request('/api/auth/login', 'POST', { username: 'person0', password: 'incorrect' })));
  assert.equal((await f.request('/api/auth/login', 'POST', { username: 'person0', password })).status, 429);
});
test('audit: JSON null is rejected as invalid input rather than server error', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/auth/login', 'POST', null)).status, 400);
});
test('audit: preparation validation rolls back and does not create partial assignments', async t => {
  const f = await fixture(t, 6);
  assert.equal((await f.request('/api/admin/prepare', 'POST', {})).status, 400);
  assert.equal(f.one('SELECT COUNT(*) n FROM partners').n, 0);
  assert.equal(f.one('SELECT prepared FROM settings').prepared, 0);
});
test('audit: missing facts and missing gifts block preparation', async t => {
  const f = await fixture(t);
  f.run("UPDATE users SET facts='[]' WHERE id='u0'");
  assert.equal((await f.request('/api/admin/prepare', 'POST', {})).status, 400);
  f.run("UPDATE users SET facts=? WHERE id='u0'", facts); f.run("DELETE FROM gifts WHERE id='g0'");
  assert.equal((await f.request('/api/admin/prepare', 'POST', {})).status, 400);
  assert.equal(f.one('SELECT COUNT(*) n FROM mystery').n, 0);
});
test('audit: minimum seven players receive five unique targets without self targets', async t => {
  const f = await fixture(t, 7); await f.prepare();
  assert.equal(f.all('SELECT * FROM mystery').length, 35);
  assert.equal(f.one('SELECT COUNT(*) n FROM mystery WHERE player=target').n, 0);
  for (const row of f.all('SELECT player,COUNT(DISTINCT target) n FROM mystery GROUP BY player')) assert.equal(row.n, 5);
  assert.equal((await f.request('/api/admin/prepare', 'POST', {})).status, 409);
});
test('audit: prepared games reject employee additions and fact edits', async t => {
  const f = await fixture(t); await f.prepare();
  assert.equal((await f.request('/api/admin/employees', 'POST', { username: 'newperson', name: 'New Person', password })).status, 409);
  assert.equal((await f.request('/api/admin/employees/u0', 'PUT', { name: 'Changed', facts: JSON.parse(facts) })).status, 409);
});
test('audit: employee request begun before preparation cannot add an unassigned player afterward', async t => {
  const f = await fixture(t);
  const pending = await f.slow('/admin/employees', { username: 'lateperson', name: 'Late Person', password });
  await f.prepare();
  const result = await pending.finish();
  assert.deepEqual([result.status, f.one('SELECT COUNT(*) n FROM users WHERE role=\'employee\'').n], [409, 8], 'in-flight employee creation must recheck prepared state');
});
test('audit: concurrent duplicate employee registration returns conflict rather than server error', async t => {
  const f = await fixture(t);
  const results = await Promise.all(Array.from({ length: 2 }, () => f.request('/api/admin/employees', 'POST', { username: 'duplicate', name: 'Duplicate Person', password })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
});
test('audit: mystery rejects own ID, another player question and duplicate answers', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('mystery');
  const q = f.one("SELECT * FROM mystery WHERE player='u0'");
  assert.equal((await f.request('/api/mystery/answer', 'POST', { id: q.id, chosen: 'u0' }, 'u0')).status, 400);
  assert.equal((await f.request('/api/mystery/answer', 'POST', { id: q.id, chosen: q.target }, 'u1')).status, 404);
  const rs = await Promise.all(Array.from({ length: 3 }, () => f.request('/api/mystery/answer', 'POST', { id: q.id, chosen: q.target }, 'u0')));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409, 409]);
  assert.equal(f.app.score('u0').mystery, 20);
});
test('audit: concurrent gift spins allocate exactly one distinct gift to every player', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('hunt');
  const rs = await Promise.all(Array.from({ length: 24 }, (_, i) => f.request('/api/gifts/spin', 'POST', {}, 'u' + (i % 8))));
  assert.ok(rs.every(r => r.status === 200));
  assert.equal(f.one('SELECT COUNT(DISTINCT assigned) n FROM gifts WHERE assigned IS NOT NULL').n, 8);
  assert.equal(new Set(rs.map(r => r.body.id)).size, 8);
});
test('audit: gift retry, photo privacy and approval score transitions work', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('hunt');
  const { id } = await f.ok('/gifts/spin', 'POST', {}, 'u0');
  assert.equal((await f.request('/api/gifts/' + id + '/photo', 'POST', png, 'u1')).status, 404);
  await f.ok('/gifts/' + id + '/photo', 'POST', png, 'u0');
  assert.equal((await f.request('/api/gifts/' + id + '/photo', 'GET', undefined, 'u1')).status, 404);
  await f.ok('/admin/gifts/' + id + '/review', 'POST', { status: 'retry', note: 'Try another photo' });
  assert.equal(f.app.score('u0').gift, 0);
  await f.ok('/gifts/' + id + '/photo', 'POST', png, 'u0');
  await f.ok('/admin/gifts/' + id + '/review', 'POST', { status: 'approved' });
  assert.equal(f.app.score('u0').gift, 100);
  assert.equal((await f.request('/api/gifts/' + id + '/photo', 'POST', png, 'u0')).status, 409);
});
test('audit: truncated image signature cannot be accepted as valid photo', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('hunt');
  const { id } = await f.ok('/gifts/spin', 'POST', {}, 'u0');
  const invalid = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  assert.equal((await f.request('/api/gifts/' + id + '/photo', 'POST', invalid, 'u0')).status, 415);
});
test('audit: photo upload above 5 MB is rejected without persisting a photo', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('hunt');
  const { id } = await f.ok('/gifts/spin', 'POST', {}, 'u0');
  const bytes = Buffer.alloc(5 * 1024 * 1024 + 1); png.copy(bytes);
  assert.equal((await f.request('/api/gifts/' + id + '/photo', 'POST', bytes, 'u0')).status, 413);
  assert.equal(f.one('SELECT photo FROM gifts WHERE id=?', id).photo, null);
});
test('audit: slow second upload cannot overwrite an already approved gift and remove points', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('hunt');
  const { id } = await f.ok('/gifts/spin', 'POST', {}, 'u0');
  const pending = await f.slow('/gifts/' + id + '/photo', png, 'u0');
  await f.ok('/gifts/' + id + '/photo', 'POST', png, 'u0');
  await f.ok('/admin/gifts/' + id + '/review', 'POST', { status: 'approved' });
  assert.equal(f.app.score('u0').gift, 100);
  const result = await pending.finish();
  assert.deepEqual([result.status, f.app.score('u0').gift], [409, 100]);
});
test('audit: closing hunt rejects an already streaming upload', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('hunt');
  const { id } = await f.ok('/gifts/spin', 'POST', {}, 'u0');
  const pending = await f.slow('/gifts/' + id + '/photo', png, 'u0');
  await f.ok('/admin/tasks', 'PUT', { task: 'hunt', open: false });
  assert.equal((await pending.finish()).status, 403);
});
test('audit: quiz validates question categories, duplicate answers and reorder permutations', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('quiz');
  assert.equal((await f.request('/api/admin/quiz/control', 'POST', { action: 'start' })).status, 400);
  assert.equal((await f.request('/api/admin/questions', 'POST', { question: 'Valid question', answers: ['Same','Same','Three','Four'], correct: 0, explanation: '', category: 'newyear', seconds: 10 })).status, 400);
  assert.equal((await f.request('/api/admin/questions/reorder', 'PATCH', { ids: ['nonexistent'] })).status, 400);
});
test('audit: quiz reveals no correct answer early and rejects stale, duplicate or late answers', async t => {
  const f = await fixture(t); await f.quiz();
  const q = await f.ok('/quiz', 'GET', undefined, 'u0'); assert.equal(q.question.correct, undefined);
  assert.equal((await f.request('/api/quiz/answer', 'POST', { id: 'wrong', choice: 0 }, 'u0')).status, 409);
  await f.ok('/quiz/answer', 'POST', { id: q.question.id, choice: 0 }, 'u0');
  assert.equal((await f.request('/api/quiz/answer', 'POST', { id: q.question.id, choice: 1 }, 'u0')).status, 409);
  assert.equal(f.app.score('u0').quiz, 10);
  await f.ok('/quiz/join', 'POST', {}, 'u1'); f.advance(10000);
  assert.equal((await f.request('/api/quiz/answer', 'POST', { id: q.question.id, choice: 0 }, 'u1')).status, 409);
  assert.equal((await f.ok('/quiz', 'GET', undefined, 'u0')).question.correct, 0);
});
test('audit: quiz locks editing and rejects invalid transitions and restarting final quiz', async t => {
  const f = await fixture(t); await f.quiz();
  const q = f.one('SELECT id FROM questions');
  assert.equal((await f.request('/api/admin/questions/' + q.id, 'DELETE')).status, 409);
  assert.equal((await f.request('/api/admin/quiz/control', 'POST', { action: 'next' })).status, 409);
  await f.ok('/admin/quiz/control', 'POST', { action: 'finish' });
  assert.equal((await f.request('/api/admin/quiz/control', 'POST', { action: 'start' })).status, 409);
});
test('audit: all task closures prevent further writes and keep scores', async t => {
  const f = await fixture(t); await f.prepare();
  for (const [path, method, data] of [['/mystery/answer','POST',{}], ['/gifts/spin','POST',{}], ['/quiz/join','POST',{}], ['/quiz/answer','POST',{}]]) assert.equal((await f.request('/api' + path, method, data, 'u0')).status, 403);
  assert.equal((await f.request('/api/leaderboard', 'GET', undefined, 'u0')).status, 403);
});
test('audit: leaderboard sorts three-task totals and excludes organizer', async t => {
  const f = await fixture(t); await f.prepare();
  f.run("UPDATE mystery SET correct=1,chosen=target WHERE player='u0'");
  await f.open('leaderboard'); const { rows } = await f.ok('/leaderboard', 'GET', undefined, 'u0');
  assert.equal(rows.length, 8); assert.equal(rows[0].id, 'u0'); assert.equal(rows[0].total, 100);
  assert.ok(rows.every(r => r.total === r.mystery + r.gift + r.quiz && r.total <= 300 && !('letters' in r)));
});
test('audit: quiz deadline and assignments survive restart', async t => {
  const f = await fixture(t); await f.quiz();
  f.run('INSERT INTO letters VALUES(?,?,?,?,?)', 'archived-letter', 'u0', 'u1', f.app.store.encrypt('A persistent private letter'), 1);
  f.run('INSERT INTO drafts VALUES(?,?,?)', 'u0', 'u2', f.app.store.encrypt('A persistent private draft'));
  const before = f.one('SELECT * FROM quiz');
  const next = await f.restart();
  assert.equal(next.store.one('SELECT deadline FROM quiz').deadline, before.deadline);
  assert.equal(next.store.one('SELECT COUNT(*) n FROM mystery').n, 40);
  assert.equal(next.store.one('PRAGMA integrity_check').integrity_check, 'ok');
});
test('audit: data cannot silently reopen with a missing encryption key', async t => {
  const f = await fixture(t); await f.restart();
  renameSync(join(f.dir, 'letters.key'), join(f.dir, 'letters.saved'));
  assert.throws(() => createApp({ dataDir: f.dir }), /letters.key missing/);
});
test('audit: static app, nested route and missing assets return appropriate responses', async t => {
  const f = await fixture(t);
  for (const path of ['/', '/profile']) {
    const r = await f.request(path); assert.equal(r.status, 200); assert.ok(r.body.includes('<div id="root">'));
  }
  assert.equal((await f.request('/missing.png')).status, 404);
  assert.equal((await f.request('/favicon.png', 'HEAD')).status, 200);
});
test('audit: CSV import handles quoted fields, refuses duplicate users and preserves generated credentials', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dogdlol-csv-audit-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'employees.csv'), destination = join(dir, 'private-access.csv');
  writeFileSync(source, 'name,email,department\n"Person, One",one@example.com,"Team ""A"""\nPerson Two,two@example.com,Team B\n');
  const result = spawnSync(process.execPath, ['server/accounts.mjs', 'import', source, destination], { env: { ...process.env, DATA_DIR: join(dir, 'db') }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.ok(readFileSync(destination, 'utf8').includes('one@example.com'));
  writeFileSync(source, 'name,email\nPerson One,duplicate@example.com\nPerson Two,duplicate@example.com\n');
  const duplicate = spawnSync(process.execPath, ['server/accounts.mjs', 'import', source, join(dir, 'duplicate.csv')], { env: { ...process.env, DATA_DIR: join(dir, 'db') }, encoding: 'utf8' });
  assert.equal(duplicate.status, 1); assert.ok(duplicate.stderr.includes('Давхардсан'));
});
test('audit: concurrent employee additions cannot exceed the hundred-player limit', async t => {
  const f = await fixture(t, 99);
  const results = await Promise.all(['newperson1', 'newperson2'].map(username => f.request('/api/admin/employees', 'POST', { username, name: 'New Person', password })));
  assert.deepEqual([results.map(r => r.status).sort(), f.one("SELECT COUNT(*) n FROM users WHERE role='employee'").n], [[201, 400], 100]);
});
test('audit: CSV import rejects usernames too long for the login form and API', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dogdlol-csv-length-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'employees.csv');
  const email = 'a'.repeat(60) + '@' + 'b'.repeat(20) + '.com';
  writeFileSync(source, 'name,email\nLong Username,' + email + '\n');
  const result = spawnSync(process.execPath, ['server/accounts.mjs', 'import', source, join(dir, 'private.csv')], { env: { ...process.env, DATA_DIR: join(dir, 'db') }, encoding: 'utf8' });
  assert.equal(result.status, 1, 'import must not create accounts whose username exceeds the login limit of 80');
});
test('audit: employee edits and gift edits persist, assigned gifts cannot be edited', async t => {
  const f = await fixture(t);
  await f.ok('/admin/employees/u0', 'PUT', { name: 'Edited Person', department: 'Edited Team', facts: JSON.parse(facts) });
  assert.equal(f.one("SELECT name FROM users WHERE id='u0'").name, 'Edited Person');
  await f.ok('/admin/gifts/g0', 'PUT', { label: 'Edited Gift', clue: 'Edited first clue', second_clue: 'Edited second clue' });
  assert.equal(f.one("SELECT label FROM gifts WHERE id='g0'").label, 'Edited Gift');
  await f.prepare(); await f.open('hunt');
  const { id } = await f.ok('/gifts/spin', 'POST', {}, 'u0');
  assert.equal((await f.request('/api/admin/gifts/' + id, 'PUT', { label: 'Changed', clue: 'Changed clue', second_clue: 'Another clue' })).status, 409);
});
test('audit: question create, edit, delete and reorder work before quiz starts', async t => {
  const f = await fixture(t);
  const q = { question: 'Valid test question', answers: ['One','Two','Three','Four'], correct: 1, explanation: 'A valid explanation', category: 'company', seconds: 30 };
  await f.ok('/admin/questions', 'POST', q); await f.ok('/admin/questions', 'POST', q);
  const [a, b] = f.all('SELECT * FROM questions ORDER BY position');
  await f.ok('/admin/questions/' + a.id, 'PUT', { ...q, question: 'Edited question' });
  assert.equal(f.one('SELECT question FROM questions WHERE id=?', a.id).question, 'Edited question');
  await f.ok('/admin/questions/reorder', 'PATCH', { ids: [b.id, a.id] });
  assert.equal(f.one('SELECT id FROM questions ORDER BY position LIMIT 1').id, b.id);
  await f.ok('/admin/questions/' + b.id, 'DELETE'); assert.equal(f.one('SELECT COUNT(*) n FROM questions').n, 1);
});
test('audit: dates require an actual Monday and valid times', async t => {
  const f = await fixture(t);
  for (const start_date of ['2026-12-15', '2026-02-30', 'not-a-date']) assert.equal((await f.request('/api/admin/settings', 'PUT', { start_date, opening_time: '09:00', friday_time: '16:00' })).status, 400);
  assert.equal((await f.request('/api/admin/settings', 'PUT', { start_date: '2026-12-14', opening_time: '24:00', friday_time: '16:00' })).status, 400);
  await f.ok('/admin/settings', 'PUT', { start_date: '2026-12-14', opening_time: '09:00', friday_time: '16:00' });
  assert.equal((await f.ok('/state', 'GET', undefined, 'u0')).stage, 0);
  // Keep this date-stage check independent of the separate 12-hour expiry test.
  f.run('UPDATE sessions SET expires=expires+86400000');
  f.advance(86400000); assert.equal((await f.ok('/state', 'GET', undefined, 'u0')).stage, 1);
});
test('audit: malformed JSON, wrong content type and oversized JSON are rejected', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/auth/login', 'POST', Buffer.from('{'))).status, 415);
  assert.equal((await f.request('/api/auth/login', 'POST', Buffer.from('{'), 'anonymous', { 'Content-Type': 'application/json' })).status, 400);
  assert.equal((await f.request('/api/auth/login', 'POST', { username: 'a'.repeat(33000), password })).status, 413);
});
test('audit: every player receives balanced mystery targets in a hundred-player game', async t => {
  const f = await fixture(t, 100); await f.prepare();
  assert.equal(f.one('SELECT COUNT(*) n FROM mystery').n, 500);
  assert.equal(f.one('SELECT COUNT(DISTINCT target) n FROM mystery').n, 100);
  assert.ok(f.all('SELECT target,COUNT(*) n FROM mystery GROUP BY target').every(r => r.n === 5));
});
test('audit: malformed HTTP request target cannot crash the server process', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dogdlol-url-audit-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const moduleUrl = new URL('../server/app.mjs', import.meta.url).href;
  const script = `
    import { createApp } from ${JSON.stringify(moduleUrl)};
    import { request } from 'node:http';
    const app = createApp({dataDir: ${JSON.stringify(dir)}});
    app.server.listen(0, '127.0.0.1', () => {
      const req = request({host:'127.0.0.1', port:app.server.address().port, path:'http://[', method:'GET'}, res => {
        res.resume(); res.on('end', () => app.server.close(() => app.store.db.close()));
      });
      req.on('error', () => app.server.close(() => app.store.db.close())); req.end();
    });`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
});
test('admin: web CSV import creates usable accounts with facts and only returns new credentials', async t => {
  const f = await fixture(t);
  const csv = 'name,email,department,branch,fact1,fact2\nNew Person,new+test@example.com,Team A,ub,First valid fact,Second valid fact\n';
  assert.equal((await f.request('/api/admin/employees/import', 'POST', { csv }, 'u0')).status, 403);
  const result = await f.ok('/admin/employees/import', 'POST', { csv });
  assert.equal(result.count, 1);
  const row = f.one('SELECT * FROM users WHERE username=?', 'new+test@example.com');
  assert.equal(JSON.parse(row.facts).length, 2);
  const { parseCsv } = await import('../server/people.mjs');
  const [, [name, username, department, generatedPassword]] = parseCsv(result.credentials);
  assert.equal(name, 'New Person'); assert.equal(department, 'Team A');
  assert.equal((await f.request('/api/auth/login', 'POST', { username, password: generatedPassword }, 'anonymous')).status, 200);
  assert.ok(!JSON.stringify(await f.ok('/admin/data')).includes(generatedPassword));
  assert.equal((await f.ok('/admin/employees/import', 'POST', { csv })).count, 0);
  await f.ok('/admin/gifts', 'POST', { label: 'Extra gift', clue: 'First extra clue', second_clue: 'Second extra clue' });
  await f.ok('/admin/employees/' + row.id, 'PUT', { name: row.name, facts: JSON.parse(row.facts), imageData: 'data:image/png;base64,' + png.toString('base64') });
  await f.prepare(); assert.equal((await f.request('/api/admin/employees/import', 'POST', { csv })).status, 409);
});
test('admin: invalid CSV is atomic and CLI supports more than thirty employees', async t => {
  const f = await fixture(t);
  const csv = 'name,email\nNew Person,new@example.com\nInvalid,bad\n';
  assert.equal((await f.request('/api/admin/employees/import', 'POST', { csv })).status, 400);
  assert.equal(f.one('SELECT COUNT(*) n FROM users').n, 9);
  const dir = mkdtempSync(join(tmpdir(), 'dogdlol-csv-many-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'employees.csv');
  writeFileSync(source, 'name,email\n' + Array.from({ length: 31 }, (_, i) => `Person ${i},person${i}@example.com`).join('\n'));
  const result = spawnSync(process.execPath, ['server/accounts.mjs', 'import', source, join(dir, 'private.csv')], { env: { ...process.env, DATA_DIR: join(dir, 'db') }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
test('admin: inactive setup assignments can be cancelled without losing employees and content', async t => {
  const f = await fixture(t); await f.prepare();
  assert.equal((await f.ok('/admin/data')).registrationLocked, true);
  assert.equal((await f.request('/api/admin/unprepare', 'POST', {}, 'u0')).status, 403);
  await f.ok('/admin/unprepare', 'POST', {});
  assert.equal((await f.ok('/admin/data')).registrationLocked, false);
  assert.equal(f.one('SELECT COUNT(*) n FROM mystery').n, 0);
  assert.equal(f.one('SELECT COUNT(*) n FROM partners').n, 0);
  assert.equal(f.one('SELECT COUNT(*) n FROM gifts').n, 8);
  assert.equal(f.one('SELECT COUNT(*) n FROM users').n, 9);
  assert.ok((await f.ok('/state', 'GET', undefined, 'u0')).access.every(a => !a.open));
  await f.prepare(); assert.equal(f.one('SELECT COUNT(*) n FROM mystery').n, 40);
});
test('admin: active games cannot have their assignments reset or participant deleted', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('hunt');
  const { id } = await f.ok('/gifts/spin', 'POST', {}, 'u0');
  assert.equal((await f.request('/api/admin/unprepare', 'POST', {})).status, 409);
  assert.equal((await f.request('/api/admin/employees/u0', 'DELETE')).status, 409);
  assert.equal((await f.request('/api/admin/gifts/' + id, 'DELETE')).status, 409);
  assert.equal((await f.request('/api/admin/gifts/' + f.one('SELECT id FROM gifts WHERE assigned IS NULL').id, 'DELETE')).status, 409);
});
test('admin: typo participant and spare gift can be deleted before assignments', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/admin/employees/u0', 'DELETE', undefined, 'u1')).status, 403);
  assert.equal((await f.request('/api/admin/employees/admin', 'DELETE')).status, 404);
  await f.ok('/admin/employees/u0', 'DELETE'); assert.equal((await f.request('/api/state', 'GET', undefined, 'u0')).status, 401);
  await f.ok('/admin/gifts/g0', 'DELETE'); assert.equal(f.one('SELECT COUNT(*) n FROM gifts').n, 7);
});
for (const task of ['mystery', 'quiz', 'quiz-control']) {
  test('regression: closing task rejects slow pending ' + task + ' writes', async t => {
    const f = await fixture(t);
    let path, data, who = 'u0', method = 'POST';
    if (task === 'quiz' || task === 'quiz-control') {
      await f.quiz(); const q = await f.ok('/quiz', 'GET', undefined, 'u0');
      path = task === 'quiz' ? '/quiz/answer' : '/admin/quiz/control';
      data = task === 'quiz' ? { id: q.question.id, choice: 0 } : { action: 'reveal' };
      if (task === 'quiz-control') who = 'admin';
    } else if (task === 'mystery') {
      await f.prepare(); await f.open(task); const q = f.one("SELECT * FROM mystery WHERE player='u0'");
      path = '/mystery/answer'; data = { id: q.id, chosen: q.target };
    }
    const pending = await f.slow(path, data, who, method);
    await f.ok('/admin/tasks', 'PUT', { task: task.startsWith('quiz') ? 'quiz' : task, open: false });
    assert.equal((await pending.finish()).status, 403);
  });
}
test('regression: pending question edit cannot change a quiz that has just started', async t => {
  const f = await fixture(t); await f.quiz();
  // Return to lobby for setup, then race a streaming edit against starting.
  f.run("UPDATE quiz SET stage='lobby'");
  const id = f.one('SELECT id FROM questions ORDER BY position').id;
  const pending = await f.slow('/admin/questions/' + id, { question: 'Changed question', answers: ['A','B','C','D'], correct: 1, explanation: '', category: 'newyear', seconds: 30 }, 'admin', 'PUT');
  await f.ok('/admin/quiz/control', 'POST', { action: 'start' });
  assert.equal((await pending.finish()).status, 409);
  assert.notEqual(f.one('SELECT question FROM questions WHERE id=?', id).question, 'Changed question');
});

async function kahoot(t, overrides = {}) {
  const f = await fixture(t); await f.prepare(); await f.open('quiz');
  await f.ok('/admin/questions', 'POST', { question: 'Kahoot question', answers: ['One','Two','Three','Four'], correctChoices: [0], selection: 'single', points: 'standard', seconds: 30, explanation: 'Because one', ...overrides });
  await f.ok('/quiz/join', 'POST', {}, 'u0'); await f.ok('/quiz/join', 'POST', {}, 'u1');
  const ready = await f.ok('/admin/quiz/control', 'POST', { action: 'start' });
  return { ...f, ready };
}
test('kahoot: exact three-second ready phase blocks early answers and uses a common deadline', async t => {
  const f = await kahoot(t); assert.equal(f.ready.stage, 'ready');
  const id = f.ready.question.id;
  assert.equal(f.ready.deadline - f.ready.readyUntil, 30000);
  assert.equal(f.ready.question.correctChoices, undefined);
  assert.equal(f.ready.counts, null); assert.deepEqual(f.ready.standings, []);
  assert.equal((await f.request('/api/quiz/answer', 'POST', { id, choices: [0] }, 'u0')).status, 409);
  f.advance(2999); assert.equal((await f.ok('/quiz', 'GET', undefined, 'u0')).stage, 'ready');
  f.advance(1); const a = await f.ok('/quiz', 'GET', undefined, 'u0'), b = await f.ok('/quiz', 'GET', undefined, 'u1');
  assert.equal(a.stage, 'question'); assert.equal(a.deadline, b.deadline);
  assert.equal((await f.request('/api/quiz/join', 'POST', {}, 'u2')).status, 409);
  await f.ok('/quiz/answer', 'POST', { id, choices: [0] }, 'u0');
  assert.equal((await f.ok('/quiz', 'GET', undefined, 'u0')).score, 1000);
  f.advance(30000);
  assert.equal((await f.request('/api/quiz/answer', 'POST', { id, choices: [0] }, 'u1')).status, 409);
  assert.equal((await f.ok('/quiz', 'GET', undefined, 'u1')).stage, 'reveal');
});
for (const [mode, fast, slow] of [['standard', 983, 517], ['double', 1967, 1033], ['none', 0, 0]]) {
  test('kahoot: reference speed scoring matches for ' + mode, async t => {
    const f = await kahoot(t, { points: mode }); f.advance(4000);
    const id = f.ready.question.id;
    await f.ok('/quiz/answer', 'POST', { id, choices: [0] }, 'u0'); f.advance(28000);
    await f.ok('/quiz/answer', 'POST', { id, choices: [0] }, 'u1');
    const state = await f.ok('/admin/quiz/control', 'POST', { action: 'reveal' });
    assert.deepEqual(state.standings.map(r => r.score), [fast, slow]);
    assert.deepEqual(state.counts, [2,0,0,0]);
    assert.deepEqual(state.question.correctChoices, [0]);
    assert.equal(f.app.score('u0').quiz, mode === 'none' ? 0 : 98);
    assert.equal(f.app.score('u1').quiz, mode === 'none' ? 0 : 52);
  });
}
test('kahoot: multiple choice is exact-set, rejects invalid sets, and preserves one answer', async t => {
  const f = await kahoot(t, { selection: 'multiple', correctChoices: [0,2], points: 'double' }); f.advance(3000);
  const id = f.ready.question.id;
  for (const choices of [[], [0,0], [-1], [4], ['0'], [null]]) assert.equal((await f.request('/api/quiz/answer', 'POST', { id, choices }, 'u0')).status, 400);
  await f.ok('/quiz/answer', 'POST', { id, choices: [2,0] }, 'u0');
  assert.equal((await f.request('/api/quiz/answer', 'POST', { id, choices: [0] }, 'u0')).status, 409);
  await f.ok('/quiz/answer', 'POST', { id, choices: [0] }, 'u1');
  const revealed = await f.ok('/admin/quiz/control', 'POST', { action: 'reveal' });
  assert.deepEqual(revealed.counts, [2,0,1,0]);
  assert.deepEqual(revealed.standings.map(r => r.score), [2000,0]);
});
test('kahoot: result, intermediate leaderboard, final podium data and archived replay round', async t => {
  const f = await kahoot(t); f.advance(3000);
  const id = f.ready.question.id;
  await f.ok('/quiz/answer', 'POST', { id, choices: [0] }, 'u0');
  const reveal = await f.ok('/admin/quiz/control', 'POST', { action: 'reveal' }); assert.equal(reveal.stage, 'reveal');
  const board = await f.ok('/admin/quiz/control', 'POST', { action: 'next' }); assert.equal(board.stage, 'leaderboard');
  assert.deepEqual(board.standings.map(r => [r.id, r.rank, r.score]), [['u0',1,1000],['u1',2,0]]);
  const final = await f.ok('/admin/quiz/control', 'POST', { action: 'next' }); assert.equal(final.stage, 'final');
  const originalId = final.roundId;
  assert.equal((await f.request('/api/admin/quiz/rounds/' + originalId, 'GET', undefined, 'u0')).status, 403);
  const archive = await f.ok('/admin/quiz/rounds/' + originalId);
  assert.equal(archive.standings[0].score, 1000);
  assert.equal(f.one('SELECT COUNT(*) n FROM quiz_rounds').n, 1);
  const fresh = await f.ok('/admin/quiz/control', 'POST', { action: 'new' });
  assert.notEqual(fresh.roundId, originalId); assert.equal(fresh.stage, 'lobby'); assert.equal(fresh.players, 0);
  assert.equal(f.one('SELECT COUNT(*) n FROM quiz_answers').n, 0);
  assert.equal(f.app.score('u0').quiz, 100);
  assert.equal(JSON.parse(f.one('SELECT answers FROM quiz_rounds').answers)[0].points, 1000);
  assert.equal((await f.request('/api/quiz/answer', 'POST', { roundId: originalId, id, choices: [0] }, 'u0')).status, 409);
  await f.ok('/quiz/join', 'POST', {}, 'u0');
  await f.ok('/admin/questions/' + id, 'PUT', { question: 'Changed for next round', answers: ['Yes','No'], correctChoices: [1], seconds: 5, points: 'none' });
  assert.equal(JSON.parse(f.one('SELECT questions FROM quiz_rounds').questions)[0].question, 'Kahoot question');
  await f.ok('/admin/quiz/control', 'POST', { action: 'start' }); f.advance(3000);
  await f.ok('/quiz/answer', 'POST', { id, choices: [0] }, 'u0');
  await f.ok('/admin/quiz/control', 'POST', { action: 'finish' });
  assert.equal(f.app.score('u0').quiz, 100); assert.equal(f.one('SELECT COUNT(*) n FROM quiz_rounds').n, 2);
});
test('kahoot: stale and concurrent admin controls cannot skip phases or create duplicate rounds', async t => {
  const f = await kahoot(t); f.advance(3000); await f.ok('/quiz', 'GET', undefined, 'u0');
  const q = f.one('SELECT * FROM quiz WHERE id=1');
  const commands = await Promise.all([1,2].map(() => f.request('/api/admin/quiz/control', 'POST', { action: 'reveal', version: q.version, roundId: q.round_id })));
  assert.deepEqual(commands.map(r => r.status).sort(), [200,409]);
  await f.ok('/admin/quiz/control', 'POST', { action: 'finish' });
  const final = f.one('SELECT * FROM quiz');
  const newCommands = await Promise.all([1,2].map(() => f.request('/api/admin/quiz/control', 'POST', { action: 'new', roundId: final.round_id, version: final.version })));
  assert.deepEqual(newCommands.map(r => r.status).sort(), [200,409]);
  assert.equal(f.one('SELECT COUNT(*) n FROM quiz_rounds').n, 1);
});
test('kahoot: custom question count, 2-8 options, flexible categories, and leaderboard cutoff', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('quiz');
  for (let i=0; i<12; i++) await f.ok('/admin/questions', 'POST', { question: 'Flexible question ' + i, answers: Array.from({length: i === 0 ? 8 : 2}, (_, j) => 'Answer ' + j), correctChoices: [0], seconds: i === 0 ? 5 : 240, category: 'general' });
  await f.ok('/admin/quiz/settings', 'PUT', { leaderboardFirst: 1 });
  await f.ok('/quiz/join', 'POST', {}, 'u0');
  assert.equal((await f.ok('/admin/quiz/control', 'POST', { action: 'start' })).total, 12);
  assert.equal((await f.request('/api/admin/quiz/settings', 'PUT', { leaderboardFirst: 2 })).status, 409);
  f.advance(3000); await f.ok('/quiz'); await f.ok('/admin/quiz/control', 'POST', { action: 'reveal' });
  assert.equal((await f.ok('/admin/quiz/control', 'POST', { action: 'next' })).stage, 'leaderboard');
  assert.equal((await f.ok('/admin/quiz/control', 'POST', { action: 'next' })).stage, 'ready');
  f.advance(3000); await f.ok('/quiz'); await f.ok('/admin/quiz/control', 'POST', { action: 'reveal' });
  const skipped = await f.ok('/admin/quiz/control', 'POST', { action: 'next' });
  assert.equal(skipped.stage, 'ready'); assert.equal(skipped.position, 2);
});
test('kahoot: question images are decoded, private to current question and survive editing', async t => {
  const f = await fixture(t); await f.prepare(); await f.open('quiz');
  const values = { question: 'A question with image', answers: ['Yes','No'], correctChoices: [0], seconds: 20 };
  const { id } = await f.ok('/admin/questions', 'POST', { ...values, imageData: 'data:image/png;base64,' + png.toString('base64') });
  assert.equal((await f.request('/api/quiz/questions/' + id + '/image', 'GET', undefined, 'u0')).status, 404);
  assert.equal((await f.request('/api/quiz/questions/' + id + '/image')).status, 200);
  assert.equal((await f.request('/api/admin/questions', 'POST', { ...values, imageData: 'data:image/png;base64,aGVsbG8=' })).status, 415);
  await f.ok('/admin/questions/' + id, 'PUT', values); assert.ok(f.one('SELECT image FROM questions WHERE id=?', id).image);
  await f.ok('/quiz/join', 'POST', {}, 'u0');
  await f.ok('/admin/quiz/control', 'POST', { action: 'start' });
  const image = await f.request('/api/quiz/questions/' + id + '/image', 'GET', undefined, 'u0');
  assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/webp');
  await f.ok('/admin/quiz/control', 'POST', { action: 'finish' });
  await f.ok('/admin/quiz/control', 'POST', { action: 'new' });
  await f.ok('/admin/questions/' + id, 'PUT', { ...values, removeImage: true });
  assert.equal((await f.request('/api/quiz/questions/' + id + '/image')).status, 404);
});
test('kahoot: half-point rounding matches the reference Python calculation', async () => {
  const { speedPoints } = await import('../server/quiz.mjs');
  assert.equal(speedPoints(20, 10020, 'standard', true), 750);
  assert.equal(speedPoints(20, 10060, 'standard', true), 752);
  assert.equal(speedPoints(30, 29000, 'standard', true), 983);
  assert.equal(speedPoints(30, 1000, 'double', true), 1033);
  assert.equal(speedPoints(20, 20000, 'double', false), 0);
});

test('childhood photos: admin upload is atomic, required for preparation and private to assigned questions', async t => {
  const f = await fixture(t);
  const values = { name: 'Edited Person', facts: JSON.parse(facts) };
  await f.ok('/admin/employees/u0', 'PUT', { ...values, imageData: 'data:image/png;base64,' + png.toString('base64') });
  const stored = f.one('SELECT childhood_photo FROM users WHERE id=?', 'u0').childhood_photo;
  assert.equal((await sharp(stored).metadata()).format, 'webp');
  assert.equal((await f.request('/api/admin/employees/u0/photo', 'GET', undefined, 'u1')).status, 403);
  assert.equal((await f.request('/api/admin/employees/u0/photo', 'GET', undefined, 'anonymous')).status, 401);
  assert.equal((await f.request('/api/admin/employees/u0', 'PUT', { ...values, name: 'Invalid Update', imageData: 'data:image/png;base64,aGVsbG8=' })).status, 415);
  assert.equal(f.one('SELECT name FROM users WHERE id=?', 'u0').name, values.name);
  assert.deepEqual(f.one('SELECT childhood_photo FROM users WHERE id=?', 'u0').childhood_photo, stored);
  await f.ok('/admin/employees/u0', 'PUT', values);
  assert.deepEqual(f.one('SELECT childhood_photo FROM users WHERE id=?', 'u0').childhood_photo, stored);
  await f.ok('/admin/employees/u0', 'PUT', { ...values, removeImage: true });
  assert.equal((await f.request('/api/admin/prepare', 'POST', {})).status, 400);
  await f.ok('/admin/employees/u0', 'PUT', { ...values, imageData: 'data:image/png;base64,' + png.toString('base64') });
  await f.prepare(); await f.open('mystery');
  const state = await f.ok('/state', 'GET', undefined, 'u0');
  const question = state.mystery[0];
  assert.equal(question.photo, '/api/mystery/' + question.id + '/photo');
  assert.equal(question.target, undefined);
  assert.ok(state.employees.every(p => p.photo === undefined));
  const response = await f.request(question.photo, 'GET', undefined, 'u0');
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.equal((await f.request(question.photo, 'GET', undefined, 'u1')).status, 404);
  assert.equal((await f.request('/api/admin/employees/u0', 'PUT', values)).status, 409);
  await f.ok('/admin/tasks', 'PUT', { task: 'mystery', open: false });
  assert.equal((await f.request(question.photo, 'GET', undefined, 'u0')).status, 403);
});

test('mystery: two facts are required and legacy third facts are excluded from both screens', async t => {
  const f = await fixture(t);
  const legacy = ['First legacy fact', 'Second legacy fact', 'Third legacy fact'];
  f.run("UPDATE users SET facts=? WHERE role='employee'", JSON.stringify(legacy));
  const admin = await f.ok('/admin/data');
  assert.ok(admin.employees.filter(p => p.role === 'employee').every(p => p.facts.length === 2 && !p.facts.includes(legacy[2])));
  assert.equal((await f.request('/api/admin/employees/u0', 'PUT', { name: 'Person Zero', facts: legacy })).status, 400);
  assert.equal((await f.request('/api/admin/employees/u0', 'PUT', { name: 'Person Zero', facts: [legacy[0]] })).status, 400);
  await f.ok('/admin/employees/u0', 'PUT', { name: 'Person Zero', facts: legacy.slice(0, 2) });
  await f.prepare(); await f.open('mystery');
  const state = await f.ok('/state', 'GET', undefined, 'u0');
  assert.ok(state.mystery.every(q => q.facts.length === 2 && q.photo && !q.facts.includes(legacy[2])));
});

test('branches: concurrent spins stay in their branch and allocate each gift once', async t => {
  const f = await fixture(t);
  for (let i = 4; i < 8; i++) {
    await f.ok('/admin/employees/u' + i + '/branch', 'PATCH', { branch: 'uvurkhangai' });
    await f.ok('/admin/gifts/g' + i, 'PUT', { label: 'Gift ' + i, clue: 'First clue', second_clue: 'Second clue', branch: 'uvurkhangai' });
  }
  await f.prepare(); await f.open('hunt');
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => f.ok('/gifts/spin', 'POST', {}, 'u' + i)));
  assert.equal(new Set(results.map(r => r.id)).size, 8);
  assert.equal(f.one('SELECT COUNT(*) n FROM gifts g JOIN users u ON u.id=g.assigned WHERE g.branch<>u.branch').n, 0);
  for (let i = 0; i < 8; i++) assert.equal((await f.ok('/gifts/spin', 'POST', {}, 'u' + i)).id, results[i].id);
  await f.ok('/admin/tasks', 'PUT', { task: 'hunt', open: false });
  assert.equal((await f.request('/api/admin/employees/u0/branch', 'PATCH', { branch: 'uvurkhangai' })).status, 409);
});

test('branches: unclassified records and a shortage in one branch block readiness despite enough total gifts', async t => {
  const f = await fixture(t);
  f.run("UPDATE users SET branch='' WHERE id='u0'");
  assert.equal((await f.request('/api/admin/prepare', 'POST', {})).status, 409);
  await f.ok('/admin/employees/u0/branch', 'PATCH', { branch: 'uvurkhangai' });
  assert.equal((await f.request('/api/admin/prepare', 'POST', {})).status, 409);
  assert.equal(f.one('SELECT COUNT(*) n FROM mystery').n, 0);
  await f.ok('/admin/gifts/g0', 'PUT', { label: 'Gift Zero', clue: 'First clue', second_clue: 'Second clue', branch: 'uvurkhangai' });
  await f.prepare();
  f.run("UPDATE gifts SET branch='' WHERE id='g1'");
  assert.equal((await f.request('/api/admin/tasks', 'PUT', { task: 'hunt', open: true })).status, 409);
});

test('branches: role checks, invalid values, active hunt locks and per-branch gift deletion rollback', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/admin/employees/u0/branch', 'PATCH', { branch: 'uvurkhangai' }, 'u0')).status, 403);
  assert.equal((await f.request('/api/admin/employees/u0/branch', 'PATCH', { branch: 'other' })).status, 400);
  await f.ok('/admin/employees/u0/branch', 'PATCH', { branch: 'uvurkhangai' });
  await f.ok('/admin/gifts/g0', 'PUT', { label: 'Gift Zero', clue: 'First clue', second_clue: 'Second clue', branch: 'uvurkhangai' });
  await f.ok('/admin/gifts', 'POST', { label: 'Extra UB gift', clue: 'First clue', second_clue: 'Second clue', branch: 'ub' });
  await f.prepare();
  assert.equal((await f.request('/api/admin/gifts/g0', 'DELETE')).status, 409);
  assert.ok(f.one("SELECT id FROM gifts WHERE id='g0'"));
  await f.open('hunt');
  assert.equal((await f.request('/api/admin/employees/u1/branch', 'PATCH', { branch: 'uvurkhangai' })).status, 409);
  assert.equal((await f.request('/api/admin/gifts/g1', 'PUT', { label: 'Gift One', clue: 'First clue', second_clue: 'Second clue', branch: 'uvurkhangai' })).status, 409);
});
