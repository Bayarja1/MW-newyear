import { createServer } from "node:http";
import { randomBytes, randomUUID, createHash, scrypt as scryptCb, timingSafeEqual, } from "node:crypto";
import { promisify } from "node:util";
import { readFile, stat } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { openDatabase } from "./database.mjs";
import { AccountError, assertRegistrationOpen, prepareImport, insertImport, accessCsv } from './people.mjs';
import { normalizePhoto } from './photos.mjs';
import { createQuiz, QuizError } from './quiz.mjs';
const scrypt = promisify(scryptCb);
const sha = (s) => createHash("sha256").update(s).digest("hex");
export async function hashPassword(password) {
    const salt = randomBytes(16).toString("hex");
    return salt + ":" + Buffer.from(await scrypt(password, salt, 64)).toString("hex");
}
async function verify(password, stored) {
    const [salt, hash] = stored.split(":");
    const candidate = Buffer.from(await scrypt(password, salt, 64));
    const expected = Buffer.from(hash, "hex");
    return expected.length === candidate.length && timingSafeEqual(expected, candidate);
}
class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
const fail = (status, message) => {
    throw new HttpError(status, message);
};
function str(value, min = 1, max = 200) {
    if (typeof value !== "string" || value.trim().length < min || value.trim().length > max)
        fail(400, "Талбарын утга буруу байна.");
    return value.trim();
}
function int(v, min, max) {
    if (!Number.isInteger(v) || v < min || v > max)
        fail(400, "Тоон утга буруу байна.");
    return v;
}
function shuffle(xs) {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
        const n = randomBytes(4).readUInt32BE(0) % (i + 1);
        [a[i], a[n]] = [a[n], a[i]];
    }
    return a;
}
async function body(req, limit = 32768) {
    let size = 0;
    const chunks = [];
    for await (const c of req) {
        size += c.length;
        if (size > limit)
            fail(413, "Файл эсвэл хүсэлт хэт том байна.");
        chunks.push(c);
    }
    return Buffer.concat(chunks);
}
async function jsonBody(req, limit) {
    if (!req.headers["content-type"]?.startsWith("application/json"))
        fail(415, "JSON хүсэлт шаардлагатай.");
    try {
        const value = JSON.parse((await body(req, limit)).toString());
        if (!value || typeof value !== 'object' || Array.isArray(value))
            fail(400, 'JSON объект шаардлагатай.');
        return value;
    }
    catch (e) {
        if (e.status)
            throw e;
        fail(400, "JSON утга буруу байна.");
    }
}
function dateStage(config, now) {
    if (!config.start_date)
        return -1;
    const opening = Date.parse(config.start_date + "T" + config.opening_time + ":00+08:00");
    if (now < opening)
        return -1;
    const day = Math.floor((now - Date.parse(config.start_date + "T00:00:00+08:00")) / 86400000);
    return day;
}
export function createApp({ dataDir = process.env.DATA_DIR || "./data", now = () => Date.now(), origin = process.env.APP_ORIGIN, secure = process.env.NODE_ENV === "production", dist = resolve("dist"), } = {}) {
    const store = openDatabase(dataDir);
    const { one, all, run, transaction } = store;
    const attempts = new Map();
    const settings = () => one("SELECT * FROM settings WHERE id=1");
    const countdownVideoReady = () => !!one("SELECT video IS NOT NULL AS ready FROM countdown_media WHERE id=1").ready;
    const taskAccess = () => all("SELECT task,opened FROM task_controls WHERE task<>'letters'").map((r) => ({ task: r.task, open: !!r.opened }));
    const isOpen = (task) => !!one("SELECT opened FROM task_controls WHERE task=?", task)?.opened;
    const released = () => isOpen("leaderboard");
    const branchNames = { ub: 'УБ', uvurkhangai: 'Өвөрхангай' };
    function branch(value) {
        if (!Object.hasOwn(branchNames, value ?? '')) fail(400, 'Салбарыг УБ эсвэл Өвөрхангай гэж сонгоно уу.');
        return value;
    }
    function giftReadiness() {
        if (one("SELECT COUNT(*) n FROM users WHERE active=1 AND role='employee' AND branch='' ").n) fail(409, 'Ажилтан бүрийн салбарыг сонгоно уу.');
        if (one("SELECT COUNT(*) n FROM gifts WHERE branch='' ").n) fail(409, 'Бэлэг бүрийн салбарыг сонгоно уу.');
        if (one('SELECT COUNT(*) n FROM gifts g JOIN users u ON u.id=g.assigned WHERE g.branch<>u.branch').n) fail(409, 'Оноогдсон бэлэг болон ажилтны салбар зөрүүтэй байна.');
        for (const [key, label] of Object.entries(branchNames)) {
            const needed = one("SELECT COUNT(*) n FROM users u WHERE active=1 AND role='employee' AND branch=? AND NOT EXISTS(SELECT 1 FROM gifts WHERE assigned=u.id)", key).n;
            const available = one('SELECT COUNT(*) n FROM gifts WHERE assigned IS NULL AND branch=?', key).n;
            if (available < needed) fail(409, `${label} салбарт ${needed} ажилтанд ${available} бэлэг байна. ${needed - available} бэлэг нэмж оруулна уу.`);
        }
    }
    const employees = () => all("SELECT id,name,department,branch FROM users WHERE active=1 AND role='employee' ORDER BY name");
    function completeMysteryAssignments() {
        if (!settings().mystery_prepared) return;
        const people = employees();
        transaction(() => {
            for (const player of people) {
                const assigned = new Set(all('SELECT target FROM mystery WHERE player=?', player.id).map(row => row.target));
                let position = Number(one('SELECT COALESCE(MAX(position),-1)+1 n FROM mystery WHERE player=?', player.id).n);
                for (const target of shuffle(people.filter(person => person.id !== player.id && !assigned.has(person.id)))) {
                    run('INSERT INTO mystery(id,player,target,position,active) VALUES(?,?,?,?,1)', randomUUID(), player.id, target.id, position++);
                }
            }
            run('UPDATE mystery SET active=1');
        });
    }
    completeMysteryAssignments();
    function gate(kind) {
        if (!isOpen(kind))
            fail(403, "Энэ таскийг зохион байгуулагч хаасан байна.");
        const c = settings();
        if (kind === 'mystery' && !c.mystery_prepared || kind === 'hunt' && !c.hunt_prepared)
            fail(409, "Зохион байгуулагч тоглоомыг бэлдээгүй байна.");
    }
    const quizEngine = createQuiz(store, now, isOpen, gate);
    function score(id) {
        const mystery = one('SELECT COUNT(*) total,COALESCE(SUM(correct),0) correct FROM mystery WHERE player=? AND active=1', id);
        return {
            mystery: mystery.total ? Number(mystery.correct) * 100 / Number(mystery.total) : 0,
            gift: one("SELECT COUNT(*) AS n FROM gifts WHERE assigned=? AND status='approved'", id).n
                ? 100
                : 0,
            quiz: quizEngine.eventScore(id),
        };
    }
    function mysteryScoreVisible(id) {
        const progress = one('SELECT COUNT(*) total,COALESCE(SUM(chosen IS NOT NULL),0) answered FROM mystery WHERE player=? AND active=1', id);
        if (!progress.total || progress.answered >= progress.total || settings().mystery_answers_revealed) return true;
        const session = one('SELECT deadline FROM mystery_sessions WHERE user_id=?', id);
        return !!session && now() >= session.deadline;
    }
    const quizState = user => quizEngine.state(user);
    function state(user) {
        const c = settings();
        const list = employees();
        const mysteryDone = mysteryScoreVisible(user.id);
        const mysteryResult = mysteryDone ? one('SELECT COUNT(*) total,COALESCE(SUM(correct),0) correct FROM mystery WHERE player=? AND active=1', user.id) : null;
        const gift = one("SELECT id,label,clue,second_clue,branch,status,note,found_location,photo IS NOT NULL AS hasPhoto FROM gifts WHERE assigned=?", user.id);
        const mystery = all("SELECT m.id,m.position,m.chosen,m.correct,u.name AS targetName,u.facts,u.childhood_photo IS NOT NULL AS hasPhoto FROM mystery m JOIN users u ON u.id=m.target WHERE m.player=? AND m.active=1 ORDER BY m.position", user.id).map((q) => ({
            id: q.id,
            position: q.position,
            chosen: q.chosen,
            correct: c.mystery_answers_revealed ? q.correct : null,
            targetName: c.mystery_answers_revealed ? q.targetName : null,
            facts: JSON.parse(q.facts).slice(0, 2),
            photo: q.hasPhoto ? `/api/mystery/${q.id}/photo` : null,
        }));
        const scores = score(user.id);
        if (!mysteryDone) scores.mystery = 0;
        return {
            me: {
                id: user.id,
                name: user.name,
                username: user.username,
                department: user.department,
                branch: user.branch,
                role: user.role,
            },
            settings: {
                start_date: c.start_date,
                opening_time: c.opening_time,
                friday_time: c.friday_time,
                countdown_at: c.countdown_at,
                countdownVideoReady: countdownVideoReady(),
                prepared: !!c.mystery_prepared,
                mysteryPrepared: !!c.mystery_prepared,
                huntPrepared: !!c.hunt_prepared,
                mysteryAnswersRevealed: !!c.mystery_answers_revealed,
            },
            stage: dateStage(c, now()),
            access: taskAccess(),
            released: released(),
            scores,
            mysteryResult: mysteryResult ? { correct: Number(mysteryResult.correct), total: Number(mysteryResult.total) } : null,
            employees: list,
            giftProgress: { approved: Number(one("SELECT COUNT(*) n FROM gifts WHERE status='approved'").n), total: Number(one("SELECT COUNT(*) n FROM gifts").n) },
            gift: isOpen("hunt") && gift
                ? { ...gift, photo: gift.hasPhoto ? "/api/gifts/" + gift.id + "/photo" : null }
                : null,
            mystery: isOpen("mystery") || c.mystery_answers_revealed ? mystery : [],
        };
    }
    const reply = (res, data, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(data));
    };
    const server = createServer(async (req, res) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "same-origin");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Frame-Options", "DENY");
        const method = req.method;
        try {
            let path, requestUrl;
            try { requestUrl = new URL(req.url, 'http://localhost'); path = requestUrl.pathname; }
            catch { fail(400, 'Хүсэлтийн хаяг буруу байна.'); }
            if (path === "/api/health")
                return reply(res, { ok: true });
            if (path.startsWith("/api/")) {
                if (!["GET", "HEAD"].includes(method)) {
                    if (req.headers["x-requested-with"] !== "Dogdlol")
                        fail(403, "Хүсэлт зөвшөөрөгдөөгүй.");
                    const expected = origin || `http://${req.headers.host}`;
                    if (req.headers.origin && req.headers.origin !== expected)
                        fail(403, "Өөр домэйноос хүсэлт илгээх боломжгүй.");
                }
                if (method === "POST" && path === "/api/auth/login") {
                    const b = await jsonBody(req);
                    const username = str(b.username, 1, 80).toLowerCase();
                    const password = str(b.password, 1, 256);
                    const key = req.socket.remoteAddress + ":" + username;
                    const prior = attempts.get(key);
                    if (prior && prior.until > now() && prior.count >= 8)
                        fail(429, "Олон удаа оролдлоо. 15 минутын дараа дахин оролдоно уу.");
                    if (attempts.size >= 5000)
                        for (const [k, v] of attempts)
                            if (v.until <= now() && !v.pending)
                                attempts.delete(k);
                    if (!prior && attempts.size >= 5000)
                        fail(429, 'Олон удаа оролдлоо. Түр хүлээнэ үү.');
                    // Reserve an attempt before scrypt yields to other requests.
                    const attempt = prior && prior.until > now() ? prior : { count: 0, pending: 0, until: now() + 900000 };
                    attempt.count++;
                    attempt.pending++;
                    attempts.set(key, attempt);
                    const user = one("SELECT * FROM users WHERE username=? AND active=1", username);
                    const dummy = "00000000000000000000000000000000:" + "00".repeat(64);
                    let valid;
                    try { valid = await verify(password, user?.password || dummy); }
                    finally { attempt.pending--; }
                    if (!valid || !user) {
                        fail(401, "Нэвтрэх нэр эсвэл нууц үг буруу байна.");
                    }
                    // An admin may reset a password or disable the account while hashing.
                    const current = one('SELECT password,active FROM users WHERE id=?', user.id);
                    if (!current?.active || current.password !== user.password)
                        fail(401, 'Нэвтрэх мэдээлэл өөрчлөгдсөн. Дахин нэвтэрнэ үү.');
                    if (!attempt.pending) attempts.delete(key);
                    const token = randomBytes(32).toString("hex");
                    run("DELETE FROM sessions WHERE expires<?", now());
                    run("INSERT INTO sessions VALUES(?,?,?)", sha(token), user.id, now() + 12 * 3600000);
                    res.setHeader("Set-Cookie", `dogdlol_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? "; Secure" : ""}`);
                    return reply(res, { ok: true });
                }
                const token = req.headers.cookie?.match(/(?:^|;\s*)dogdlol_session=([a-f0-9]{64})(?:;|$)/)?.[1];
                const user = token
                    ? one("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1", sha(token), now())
                    : null;
                if (!user)
                    fail(401, "Эхлээд нэвтэрнэ үү.");
                if (method === "POST" && path === "/api/auth/logout") {
                    run("DELETE FROM sessions WHERE token=?", sha(token));
                    res.setHeader("Set-Cookie", "dogdlol_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
                    return reply(res, { ok: true });
                }
                if (method === "POST" && path === "/api/auth/password") {
                    const b = await jsonBody(req);
                    if (!(await verify(str(b.current, 1, 256), user.password)))
                        fail(400, "Одоогийн нууц үг буруу.");
                    const hash = await hashPassword(str(b.password, 10, 128));
                    run("UPDATE users SET password=? WHERE id=?", hash, user.id);
                    run("DELETE FROM sessions WHERE user_id=? AND token<>?", user.id, sha(token));
                    return reply(res, { ok: true });
                }
                if (method === "GET" && path === "/api/countdown/video") {
                    const c = settings();
                    const target = Date.parse(c.countdown_at + ":00+08:00");
                    const progress = one("SELECT COUNT(*) AS total,COALESCE(SUM(status='approved'),0) AS approved FROM gifts");
                    if (!c.countdown_at || !Number.isFinite(target) || now() < target || !progress.total || progress.total !== progress.approved)
                        fail(403, "Бичлэг нээх хугацаа болоогүй байна.");
                    const media = one("SELECT video,mime FROM countdown_media WHERE id=1");
                    if (!media?.video) fail(404, "Тайлалын бичлэг оруулаагүй байна.");
                    const video = Buffer.from(media.video);
                    const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
                    if (range) {
                        const start = range[1] ? Number(range[1]) : 0;
                        const end = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1;
                        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= video.length) fail(416, "Видео муж буруу байна.");
                        res.writeHead(206, { "Content-Type": media.mime, "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${video.length}`, "Content-Length": end - start + 1 });
                        return res.end(video.subarray(start, end + 1));
                    }
                    res.writeHead(200, { "Content-Type": media.mime, "Accept-Ranges": "bytes", "Content-Length": video.length });
                    return res.end(video);
                }
                const mysteryPhoto = path.match(/^\/api\/mystery\/([^/]+)\/photo$/);
                if (mysteryPhoto && method === 'GET') {
                    if (!settings().mystery_answers_revealed) gate('mystery');
                    const row = one('SELECT u.childhood_photo AS photo FROM mystery m JOIN users u ON u.id=m.target WHERE m.id=? AND m.player=? AND m.active=1', mysteryPhoto[1], user.id);
                    if (!row?.photo) fail(404, 'Зураг олдсонгүй.');
                    res.writeHead(200, { 'Content-Type': 'image/webp' }); return res.end(row.photo);
                }
                if (method === "GET" && path === "/api/state")
                    return reply(res, state(user));
                if (method === 'GET' && path === '/api/mystery/session') {
                    gate('mystery');
                    if (user.role !== 'employee') fail(403, 'Ажилтны эрх шаардлагатай.');
                    const startedAt = now();
                    transaction(() => run('INSERT INTO mystery_sessions(user_id,started_at,deadline) VALUES(?,?,?) ON CONFLICT(user_id) DO NOTHING', user.id, startedAt, startedAt + 20 * 60 * 1000));
                    const session = one('SELECT started_at AS startedAt,deadline FROM mystery_sessions WHERE user_id=?', user.id);
                    return reply(res, { ...session, serverNow: now() });
                }
                if (method === "GET" && path === "/api/leaderboard") {
                    if (!released())
                        fail(403, "Онооны самбарыг зохион байгуулагч нээнэ.");
                    const rows = employees()
                        .map((u) => {
                        const s = score(u.id);
                        if (!mysteryScoreVisible(u.id)) s.mystery = 0;
                        return { ...u, ...s, total: Object.values(s).reduce((a, b) => a + b, 0) };
                    })
                        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
                    return reply(res, { rows });
                }
                if (user.role !== "employee" &&
                    ((method !== "GET" &&
                        (path.startsWith("/api/gifts") ||
                            path.startsWith("/api/mystery"))) ||
                        path === "/api/quiz/answer"))
                    fail(403, "Ажилтны эрх шаардлагатай.");
                if (method === "POST" && path === "/api/mystery/answer") {
                    gate("mystery");
                    const b = await jsonBody(req);
                    gate('mystery');
                    const q = one("SELECT * FROM mystery WHERE id=? AND player=? AND active=1", str(b.id), user.id);
                    if (!q)
                        fail(404, "Асуулт олдсонгүй.");
                    const session = one('SELECT deadline FROM mystery_sessions WHERE user_id=?', user.id);
                    if (!session) fail(409, 'Даалгаврын 20 минутын хугацааг эхлүүлнэ үү.');
                    if (now() >= session.deadline) fail(409, '20 минутын хугацаа дууссан. Энэ даалгаврын хариулт хаагдлаа.');
                    if (q.chosen)
                        fail(409, "Энэ асуултад хариулсан байна.");
                    if (b.chosen === user.id ||
                        !one("SELECT id FROM users WHERE id=? AND active=1 AND role='employee'", str(b.chosen)))
                        fail(400, "Ажилтан сонгоно уу.");
                    run("UPDATE mystery SET chosen=?,correct=? WHERE id=? AND chosen IS NULL", b.chosen, Number(q.target === b.chosen), q.id);
                    const progress = one('SELECT COUNT(*) total,COALESCE(SUM(chosen IS NOT NULL),0) answered FROM mystery WHERE player=? AND active=1', user.id);
                    return reply(res, { completed: progress.answered >= progress.total });
                }
                if (method === "POST" && path === "/api/gifts/spin") {
                    gate("hunt");
                    const gift = transaction(() => {
                        let g = one("SELECT id FROM gifts WHERE assigned=?", user.id);
                        if (g)
                            return g;
                        const person = one('SELECT branch FROM users WHERE id=?', user.id);
                        branch(person.branch);
                        giftReadiness();
                        g = one("SELECT id FROM gifts WHERE assigned IS NULL AND branch=? ORDER BY RANDOM() LIMIT 1", person.branch);
                        if (!g)
                            fail(409, "Сул бэлэг үлдээгүй байна.");
                        run("UPDATE gifts SET assigned=?,status='clue' WHERE id=? AND assigned IS NULL", user.id, g.id);
                        return g;
                    });
                    return reply(res, { id: gift.id });
                }
                const photoPath = path.match(/^\/api\/gifts\/([^/]+)\/photo$/);
                if (photoPath) {
                    const g = one("SELECT * FROM gifts WHERE id=?", photoPath[1]);
                    if (!g || (g.assigned !== user.id && user.role !== "admin"))
                        fail(404, "Бэлэг олдсонгүй.");
                    if (method === "GET") {
                        if (user.role !== "admin" && !isOpen("hunt"))
                            fail(403, "Бэлгийн эрэл хаалттай байна.");
                        if (!g.photo)
                            fail(404, "Зураг байхгүй.");
                        res.writeHead(200, {
                            "Content-Type": g.mime,
                            "Content-Disposition": 'inline; filename="gift-proof"',
                        });
                        return res.end(Buffer.from(g.photo));
                    }
                    if (method === "POST") {
                        gate("hunt");
                        if (g.assigned !== user.id || !["clue", "retry"].includes(g.status))
                            fail(409, "Одоо зураг солих боломжгүй.");
                        const locationValue = requestUrl.searchParams.get('location');
                        const location = locationValue === null ? '' : str(locationValue, 2, 200);
                        const bytes = await body(req, 5 * 1024 * 1024);
                        let photo;
                        try { photo = await normalizePhoto(bytes); }
                        catch { fail(415, 'Бүрэн, зөв JPG, PNG эсвэл WebP зураг оруулна уу.'); }
                        // Uploading and decoding are async: enforce the current state again.
                        gate('hunt');
                        const changed = run("UPDATE gifts SET photo=?,mime='image/webp',found_location=?,status='pending',note='' WHERE id=? AND assigned=? AND status IN ('clue','retry')", photo, location, g.id, user.id);
                        if (!changed.changes) fail(409, 'Бэлгийн төлөв өөрчлөгдсөн. Зураг солих боломжгүй.');
                        return reply(res, { ok: true });
                    }
                }
                if (path === '/api/letters' || path.startsWith('/api/letters/')) fail(410, 'Нууц захиа даалгаврыг хассан.');
                if (path === "/api/quiz" && method === "GET") {
                    if (user.role !== "admin" && !isOpen("quiz"))
                        fail(403, "Сорил хаалттай байна.");
                    return reply(res, quizState(user));
                }
                if (path === '/api/quiz/join' && method === 'POST') {
                    if (user.role !== 'employee') fail(403, 'Ажилтны эрх шаардлагатай.');
                    gate('quiz'); const b = await jsonBody(req);
                    return reply(res, quizEngine.join(user, b));
                }
                if (path === '/api/quiz/answer' && method === 'POST') {
                    gate('quiz'); const b = await jsonBody(req);
                    return reply(res, quizEngine.answer(user, b));
                }
                const quizImage = path.match(/^\/api\/quiz\/questions\/([^/]+)\/image$/);
                if (quizImage && method === 'GET') {
                    if (user.role !== 'admin') {
                        gate('quiz'); const q = quizEngine.advance();
                        if (JSON.parse(q.question_ids)[q.position] !== quizImage[1]) fail(404, 'Зураг олдсонгүй.');
                    }
                    const row = one('SELECT image FROM questions WHERE id=?', quizImage[1]);
                    if (!row?.image) fail(404, 'Зураг олдсонгүй.');
                    res.writeHead(200, { 'Content-Type': 'image/webp' }); return res.end(Buffer.from(row.image));
                }
                if (path.startsWith("/api/admin/")) {
                    if (user.role !== "admin")
                        fail(403, "Зохион байгуулагчийн эрх шаардлагатай.");
                    const archivedRound = path.match(/^\/api\/admin\/quiz\/rounds\/([^/]+)$/);
                    if (archivedRound && method === 'GET') {
                        const row = one('SELECT id,started,finished,maximum,standings FROM quiz_rounds WHERE id=?', archivedRound[1]);
                        if (!row) fail(404, 'Тойргийн дүн олдсонгүй.');
                        return reply(res, { ...row, standings: JSON.parse(row.standings) });
                    }
                    if (method === "GET" && path === "/api/admin/data") {
                        return reply(res, {
                            settings: { ...settings(), countdownVideoReady: countdownVideoReady(), prepared: !!settings().mystery_prepared, mysteryPrepared: !!settings().mystery_prepared, huntPrepared: !!settings().hunt_prepared, mysteryAnswersRevealed: !!settings().mystery_answers_revealed },
                            mysteryAnswers: settings().mystery_answers_revealed ? all("SELECT p.name AS player,t.name AS target,m.position,m.correct,c.name AS chosen FROM mystery m JOIN users p ON p.id=m.player JOIN users t ON t.id=m.target LEFT JOIN users c ON c.id=m.chosen WHERE m.active=1 ORDER BY p.name,m.position") : [],
                            registrationLocked: !!settings().mystery_prepared || !!settings().hunt_prepared,
                            access: taskAccess(),
                            employees: all("SELECT id,username,name,department,branch,role,active,facts,childhood_photo IS NOT NULL AS hasPhoto FROM users ORDER BY name").map((u) => ({ ...u, facts: JSON.parse(u.facts).slice(0, 2), photo: u.hasPhoto ? `/api/admin/employees/${u.id}/photo` : null })),
                            gifts: all("SELECT id,label,clue,second_clue,branch,assigned,status,note,found_location,photo IS NOT NULL AS hasPhoto FROM gifts ORDER BY label"),
                            questions: all("SELECT * FROM questions ORDER BY position").map(({ image, correct_choices, ...q }) => ({
                                ...q, answers: JSON.parse(q.answers), correctChoices: quizEngine.correctChoices({ ...q, correct_choices }),
                                image: image ? '/api/quiz/questions/' + q.id + '/image' : null,
                            })),
                            quiz: quizState(user),
                        });
                    }
                    if (method === 'POST' && path === '/api/admin/mystery/reveal') {
                        if (!settings().mystery_prepared) fail(409, '“Энэ хэн бэ?” тоглоомыг эхлээд бэлтгэнэ үү.');
                        run('UPDATE settings SET mystery_answers_revealed=1 WHERE id=1');
                        return reply(res, { ok: true });
                    }
                    if (method === 'POST' && path === '/api/admin/mystery/hide') {
                        if (!settings().mystery_prepared) fail(409, '“Энэ хэн бэ?” тоглоом бэлтгэгдээгүй байна.');
                        run('UPDATE settings SET mystery_answers_revealed=0 WHERE id=1');
                        return reply(res, { ok: true });
                    }
                    if (method === "POST" && path === "/api/admin/employees") {
                        assertRegistrationOpen(store);
                        const b = await jsonBody(req);
                        const username = str(b.username, 3, 80).toLowerCase();
                        if (!/^[a-z0-9._+@-]+$/.test(username))
                            fail(400, "Нэвтрэх нэрийг латин үсгээр оруулна уу.");
                        if (one("SELECT id FROM users WHERE username=?", username))
                            fail(409, "Нэвтрэх нэр давхардсан.");
                        const hash = await hashPassword(str(b.password, 10, 128));
                        transaction(() => {
                            assertRegistrationOpen(store);
                            if (one('SELECT id FROM users WHERE username=?', username)) fail(409, 'Нэвтрэх нэр давхардсан.');
                            run("INSERT INTO users(id,username,name,department,branch,role,password) VALUES(?,?,?,?,?,'employee',?)", randomUUID(), username, str(b.name, 2, 100), str(b.department || "—", 1, 100), b.branch ? branch(b.branch) : '', hash);
                        });
                        return reply(res, { ok: true }, 201);
                    }
                    if (method === 'POST' && path === '/api/admin/employees/import') {
                        const b = await jsonBody(req, 256 * 1024);
                        const records = await prepareImport(b.csv, store, hashPassword);
                        insertImport(store, records);
                        return reply(res, { count: records.length, credentials: accessCsv(records) }, 201);
                    }
                    const employeePhoto = path.match(/^\/api\/admin\/employees\/([^/]+)\/photo$/);
                    if (employeePhoto && method === 'GET') {
                        const row = one("SELECT childhood_photo AS photo FROM users WHERE id=? AND role='employee'", employeePhoto[1]);
                        if (!row?.photo) fail(404, 'Зураг олдсонгүй.');
                        res.writeHead(200, { 'Content-Type': 'image/webp' }); return res.end(row.photo);
                    }
                    const employeeBranch = path.match(/^\/api\/admin\/employees\/([^/]+)\/branch$/);
                    if (employeeBranch && method === 'PATCH') {
                        const b = await jsonBody(req), selected = branch(b.branch);
                        const person = one("SELECT id,branch FROM users WHERE id=? AND role='employee'", employeeBranch[1]);
                        if (!person) fail(404, 'Ажилтан байхгүй.');
                        if (selected !== person.branch) {
                            if (settings().hunt_prepared || isOpen('hunt')) fail(409, 'Бэлгийн эрлийн бэлтгэлийг цуцалсны дараа салбарыг өөрчилнө үү.');
                            const gift = one('SELECT branch FROM gifts WHERE assigned=?', person.id);
                            if (gift && gift.branch !== selected) fail(409, 'Бэлэг оноогдсон ажилтны салбарыг өөрчлөхгүй.');
                            run('UPDATE users SET branch=? WHERE id=?', selected, person.id);
                        }
                        return reply(res, { ok: true });
                    }
                    const ep = path.match(/^\/api\/admin\/employees\/([^/]+)$/);
                    if (ep && method === 'DELETE') {
                        transaction(() => {
                            assertRegistrationOpen(store, 0);
                            if (!one("SELECT id FROM users WHERE id=? AND role='employee'", ep[1])) fail(404, 'Ажилтан байхгүй.');
                            run('DELETE FROM sessions WHERE user_id=?', ep[1]);
                            run('DELETE FROM drafts WHERE sender=?', ep[1]);
                            run('DELETE FROM users WHERE id=?', ep[1]);
                        });
                        return reply(res, { ok: true });
                    }
                    if (ep && method === "PUT") {
                        const b = await jsonBody(req, 8 * 1024 * 1024);
                        const target = one("SELECT id FROM users WHERE id=? AND role='employee'", ep[1]);
                        if (!target) fail(404, "Ажилтан байхгүй.");
                        const name = str(b.name, 2, 100);
                        if (!Array.isArray(b.facts) || b.facts.length !== 2) fail(400, "Хоёр баримт оруулна уу.");
                        const safeFacts = b.facts.map(f => str(f, 5, 300));
                        if (settings().mystery_prepared) fail(409, "‘Энэ хэн бэ?’ бэлтгэсэн тул баримт, зураг өөрчлөхгүй.");
                        if (b.imageData !== undefined && b.removeImage) fail(400, 'Зураг нэмэх, устгахыг зэрэг хийхгүй.');
                        let image;
                        if (b.imageData !== undefined) {
                            if (typeof b.imageData !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(b.imageData)) fail(415, 'Зургийн утга буруу.');
                            const bytes = Buffer.from(b.imageData.slice(b.imageData.indexOf(',') + 1), 'base64');
                            if (bytes.length > 5 * 1024 * 1024) fail(413, 'Зураг 5 MB-аас бага байх ёстой.');
                            try { image = await normalizePhoto(bytes); } catch { fail(415, 'Бүрэн, зөв JPG, PNG эсвэл WebP зураг оруулна уу.'); }
                        }
                        if (settings().mystery_prepared) fail(409, "‘Энэ хэн бэ?’ бэлтгэсэн тул баримт, зураг өөрчлөхгүй.");
                        transaction(() => {
                            run('UPDATE users SET name=?,facts=? WHERE id=?', name, JSON.stringify(safeFacts), target.id);
                            if (image !== undefined || b.removeImage === true) run('UPDATE users SET childhood_photo=? WHERE id=?', image ?? null, target.id);
                        });
                        return reply(res, { ok: true });
                    }
                    const reset = path.match(/^\/api\/admin\/employees\/([^/]+)\/password$/);
                    if (reset && method === "POST") {
                        const b = await jsonBody(req);
                        if (!one("SELECT id FROM users WHERE id=? AND role='employee'", reset[1]))
                            fail(404, "Ажилтан олдсонгүй.");
                        const hash = await hashPassword(str(b.password, 10, 128));
                        run("UPDATE users SET password=? WHERE id=?", hash, reset[1]);
                        run("DELETE FROM sessions WHERE user_id=?", reset[1]);
                        return reply(res, { ok: true });
                    }
                    if ((path === "/api/admin/prepare" || path === "/api/admin/prepare/mystery") && method === "POST") {
                        transaction(() => {
                            if (settings().mystery_prepared) fail(409, "‘Энэ хэн бэ?’ аль хэдийн бэлэн.");
                            const people = all("SELECT id,facts,childhood_photo IS NOT NULL AS hasPhoto FROM users WHERE active=1 AND role='employee'");
                            if (people.length < 7)
                                fail(400, "Тоглоом бэлдэхэд дор хаяж 7 ажилтан шаардлагатай.");
                            if (people.some((p) => JSON.parse(p.facts).slice(0, 2).filter(f => typeof f === 'string' && f.trim().length >= 5 && f.trim().length <= 300).length !== 2))
                                fail(400, "Ажилтан бүрийн хоёр баримтыг бөглөнө үү.");
                            if (people.some(p => !p.hasPhoto)) fail(400, 'Ажилтан бүрийн бага насны зургийг оруулна уу.');
                            people.forEach(player => shuffle(people.filter(target => target.id !== player.id)).forEach((target, position) => run("INSERT INTO mystery(id,player,target,position) VALUES(?,?,?,?)", randomUUID(), player.id, target.id, position)));
                            run("UPDATE settings SET mystery_prepared=1,mystery_answers_revealed=0 WHERE id=1");
                        });
                        return reply(res, { ok: true });
                    }
                    if (path === '/api/admin/prepare/hunt' && method === 'POST') {
                        transaction(() => {
                            if (settings().hunt_prepared) fail(409, '‘Бэлгийн эрэл’ аль хэдийн бэлэн.');
                            giftReadiness();
                            run('UPDATE settings SET hunt_prepared=1 WHERE id=1');
                        });
                        return reply(res, { ok: true });
                    }
                    if ((path === '/api/admin/unprepare/mystery' || path === '/api/admin/unprepare/hunt') && method === 'POST') {
                        transaction(() => {
                            const task = path.endsWith('/mystery') ? 'mystery' : 'hunt';
                            if (task === 'mystery') {
                                if (one('SELECT COUNT(*) n FROM mystery WHERE chosen IS NOT NULL').n) fail(409, 'Хариулт өгсөн тул “Энэ хэн бэ?” тоглоомын бэлтгэлийг цуцлахгүй.');
                                run('DELETE FROM mystery');
                                run('DELETE FROM mystery_sessions');
                                run('UPDATE settings SET mystery_prepared=0,mystery_answers_revealed=0 WHERE id=1');
                            } else {
                                if (one('SELECT COUNT(*) n FROM gifts WHERE assigned IS NOT NULL').n) fail(409, 'Бэлэг оноогдсон тул “Бэлгийн эрэл” тоглоомын бэлтгэлийг цуцлахгүй.');
                                run('UPDATE settings SET hunt_prepared=0 WHERE id=1');
                            }
                            run('UPDATE task_controls SET opened=0 WHERE task=?', task);
                        });
                        return reply(res, { ok: true });
                    }
                    if (path === "/api/admin/countdown" && method === "PUT") {
                        const b = await jsonBody(req);
                        const countdownAt = str(b.countdown_at, 0, 16);
                        if (countdownAt && (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(countdownAt) ||
                            !Number.isFinite(Date.parse(countdownAt + ":00+08:00"))))
                            fail(400, "Countdown дуусах огноо, цаг буруу.");
                        run("UPDATE settings SET countdown_at=? WHERE id=1", countdownAt);
                        return reply(res, { ok: true });
                    }
                    if (path === "/api/admin/countdown/video" && method === "POST") {
                        const mime = req.headers["content-type"];
                        if (!['video/mp4', 'video/webm'].includes(mime)) fail(415, "Зөвхөн MP4 эсвэл WebM бичлэг оруулна уу.");
                        const video = await body(req, 100 * 1024 * 1024);
                        if (!video.length) fail(400, "Бичлэг хоосон байна.");
                        run("UPDATE countdown_media SET video=?,mime=? WHERE id=1", video, mime);
                        return reply(res, { ok: true });
                    }
                    if (path === "/api/admin/settings" && method === "PUT") {
                        const b = await jsonBody(req);
                        const date = str(b.start_date, 10, 10);
                        const countdownAt = b.countdown_at === undefined ? settings().countdown_at : str(b.countdown_at, 0, 16);
                        if (!Number.isFinite(Date.parse(date + "T00:00:00Z")))
                            fail(400, "Огноо буруу.");
                        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
                            new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date ||
                            new Date(date + "T00:00:00Z").getUTCDay() !== 1)
                            fail(400, "Эхлэх огноо даваа гараг байх ёстой.");
                        for (const t of [b.opening_time, b.friday_time])
                            if (typeof t !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))
                                fail(400, "Цагийн утга буруу.");
                        if (countdownAt && (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(countdownAt) ||
                            !Number.isFinite(Date.parse(countdownAt + ":00+08:00"))))
                            fail(400, "Countdown дуусах огноо, цаг буруу.");
                        if (settings().mystery_prepared &&
                            one("SELECT COUNT(*) AS n FROM mystery WHERE chosen IS NOT NULL").n > 0 &&
                            date !== settings().start_date)
                            fail(409, "Хариулт ирсэн тул долоо хоногийг өөрчлөхгүй.");
                        run("UPDATE settings SET start_date=?,opening_time=?,friday_time=?,countdown_at=? WHERE id=1", date, b.opening_time, b.friday_time, countdownAt);
                        return reply(res, { ok: true });
                    }
                    if (path === "/api/admin/tasks" && method === "PUT") {
                        const b = await jsonBody(req);
                        if (!["mystery", "hunt", "quiz", "leaderboard"].includes(b.task) ||
                            typeof b.open !== "boolean")
                            fail(400, "Таск эсвэл төлөв буруу.");
                        if (b.open && b.task === 'mystery' && !settings().mystery_prepared) fail(409, '“Энэ хэн бэ?” тоглоомыг эхлээд бэлтгэнэ үү.');
                        if (b.open && b.task === 'hunt' && !settings().hunt_prepared) fail(409, '“Бэлгийн эрэл” тоглоомыг эхлээд бэлтгэнэ үү.');
                        if (b.open && b.task === 'quiz' && !one('SELECT id FROM questions LIMIT 1')) fail(409, 'Сорилыг нээхээс өмнө асуулт оруулна уу.');
                        if (b.task === "hunt" && b.open) giftReadiness();
                        transaction(() => {
                            const previous = !!one('SELECT opened FROM task_controls WHERE task=?', b.task)?.opened;
                            if (b.task === 'mystery' && b.open && !previous)
                                run('DELETE FROM mystery_sessions');
                            run("UPDATE task_controls SET opened=? WHERE task=?", Number(b.open), b.task);
                        });
                        return reply(res, { access: taskAccess() });
                    }
                    if (path === "/api/admin/gifts" && method === "POST") {
                        if (settings().hunt_prepared) fail(409, 'Бэлгийн эрлийн бэлтгэлийг цуцалсны дараа бэлэг нэмнэ үү.');
                        const b = await jsonBody(req);
                        if (one("SELECT COUNT(*) AS n FROM gifts").n >= 100)
                            fail(400, "100 бэлэг бүртгэгдсэн байна.");
                        run("INSERT INTO gifts(id,label,clue,second_clue,branch) VALUES(?,?,?,?,?)", randomUUID(), str(b.label, 1, 100), str(b.clue, 5, 500), str(b.second_clue, 5, 500), b.branch ? branch(b.branch) : '');
                        return reply(res, { ok: true }, 201);
                    }
                    const gp = path.match(/^\/api\/admin\/gifts\/([^/]+)$/);
                    if (gp && method === 'DELETE') {
                        if (settings().hunt_prepared) fail(409, 'Бэлгийн эрлийн бэлтгэлийг цуцалсны дараа бэлэг устгана уу.');
                        const g = one('SELECT assigned,branch FROM gifts WHERE id=?', gp[1]);
                        if (!g) fail(404, 'Бэлэг байхгүй.');
                        if (g.assigned) fail(409, 'Оноогдсон бэлгийг устгахгүй.');
                        if (settings().hunt_prepared && one('SELECT COUNT(*) n FROM gifts').n <= employees().length)
                            fail(409, 'Ажилтан бүрт нэг бэлэг үлдээх шаардлагатай.');
                        transaction(() => { run('DELETE FROM gifts WHERE id=?', gp[1]); if (settings().hunt_prepared) giftReadiness(); });
                        return reply(res, { ok: true });
                    }
                    if (gp && method === "PUT") {
                        if (settings().hunt_prepared) fail(409, 'Бэлгийн эрлийн бэлтгэлийг цуцалсны дараа бэлгийн тохиргоог өөрчилнө үү.');
                        const b = await jsonBody(req);
                        const g = one("SELECT * FROM gifts WHERE id=?", gp[1]);
                        if (!g)
                            fail(404, "Бэлэг байхгүй.");
                        if (g.assigned)
                            fail(409, "Оноогдсон бэлгийн сэжүүрийг өөрчлөхгүй.");
                        const selected = b.branch === undefined ? g.branch : branch(b.branch);
                        if (selected !== g.branch && isOpen('hunt')) fail(409, 'Бэлгийн эрлийг хаасны дараа салбарыг өөрчилнө үү.');
                        run("UPDATE gifts SET label=?,clue=?,second_clue=?,branch=? WHERE id=?", str(b.label, 1, 100), str(b.clue, 5, 500), str(b.second_clue, 5, 500), selected, g.id);
                        return reply(res, { ok: true });
                    }
                    const review = path.match(/^\/api\/admin\/gifts\/([^/]+)\/review$/);
                    if (review && method === "POST") {
                        const b = await jsonBody(req);
                        if (!["approved", "retry"].includes(b.status))
                            fail(400, "Төлөв буруу.");
                        const g = one("SELECT status FROM gifts WHERE id=?", review[1]);
                        if (g?.status !== "pending")
                            fail(409, "Шалгах зураг байхгүй.");
                        run("UPDATE gifts SET status=?,note=? WHERE id=?", b.status, b.status === "retry" ? str(b.note, 5, 500) : "", review[1]);
                        return reply(res, { ok: true });
                    }
                    const qp = path.match(/^\/api\/admin\/questions(?:\/([^/]+))?$/);
                    if (qp && ["POST", "PUT", "DELETE"].includes(method)) {
                        const quiz = one("SELECT * FROM quiz WHERE id=1");
                        if (quiz.stage !== "lobby")
                            fail(409, "Сорил эхэлсэн тул асуултыг өөрчлөхгүй.");
                        if (qp[1] && !one("SELECT id FROM questions WHERE id=?", qp[1]))
                            fail(404, "Асуулт байхгүй.");
                        if (method === "DELETE") {
                            run("DELETE FROM questions WHERE id=?", qp[1]);
                            return reply(res, { ok: true });
                        }
                        const b = await jsonBody(req, 8 * 1024 * 1024);
                        if (!Array.isArray(b.answers) || b.answers.length < 2 || b.answers.length > 8)
                            fail(400, '2–8 хариулт оруулна уу.');
                        const answers = b.answers.map(a => str(a, 1, 200));
                        if (new Set(answers).size !== answers.length) fail(400, 'Хариултууд ялгаатай байх ёстой.');
                        const choices = b.correctChoices ?? [b.correct];
                        const selection = b.selection ?? 'single', points = b.points ?? 'standard';
                        if (!['single','multiple'].includes(selection) || !['standard','double','none'].includes(points)) fail(400, 'Сонголт эсвэл онооны горим буруу.');
                        if (!Array.isArray(choices) || !choices.length || new Set(choices).size !== choices.length || choices.some(i => !Number.isInteger(i) || i < 0 || i >= answers.length) || (selection === 'single' && choices.length !== 1)) fail(400, 'Зөв хариултуудыг сонгоно уу.');
                        const question = str(b.question, 5, 500), seconds = int(b.seconds, 5, 240), explanation = str(b.explanation ?? '', 0, 1000);
                        const category = b.category ?? 'general';
                        if (!['newyear','company','general'].includes(category)) fail(400, 'Ангилал сонгоно уу.');
                        let image = b.removeImage === true ? null : undefined;
                        if (b.imageData !== undefined) {
                            if (typeof b.imageData !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(b.imageData)) fail(415, 'Зургийн утга буруу.');
                            const bytes = Buffer.from(b.imageData.slice(b.imageData.indexOf(',') + 1), 'base64');
                            if (bytes.length > 5 * 1024 * 1024) fail(413, 'Зураг 5 MB хүртэл байна.');
                            try { image = await normalizePhoto(bytes); } catch { fail(415, 'Бүрэн, зөв JPG, PNG эсвэл WebP зураг оруулна уу.'); }
                        }
                        const latestQuiz = one('SELECT stage,round_id FROM quiz WHERE id=1');
                        if (latestQuiz.stage !== 'lobby' || latestQuiz.round_id !== quiz.round_id) fail(409, 'Сорилын тойрог өөрчлөгдсөн тул асуултыг дахин хадгална уу.');
                        const id = qp[1] || randomUUID();
                        transaction(() => {
                            if (qp[1]) {
                                if (!one('SELECT id FROM questions WHERE id=?', id)) fail(404, 'Асуулт байхгүй.');
                                run('UPDATE questions SET question=?,answers=?,correct=?,seconds=?,explanation=?,category=?,correct_choices=?,selection=?,points=? WHERE id=?', question, JSON.stringify(answers), choices[0], seconds, explanation, category, JSON.stringify(choices), selection, points, id);
                            } else run('INSERT INTO questions(id,question,answers,correct,explanation,category,seconds,position,correct_choices,selection,points) VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, question, JSON.stringify(answers), choices[0], explanation, category, seconds, Number(one('SELECT COALESCE(MAX(position),-1)+1 n FROM questions').n), JSON.stringify(choices), selection, points);
                            if (image !== undefined) run('UPDATE questions SET image=? WHERE id=?', image, id);
                        });
                        return reply(res, { ok: true, id });
                    }
                    if (path === "/api/admin/questions/reorder" && method === "PATCH") {
                        const b = await jsonBody(req);
                        const rows = all("SELECT id FROM questions");
                        if (!Array.isArray(b.ids) ||
                            b.ids.length !== rows.length ||
                            new Set(b.ids).size !== rows.length ||
                            b.ids.some((id) => !rows.some((q) => q.id === id)))
                            fail(400, "Асуултын дараалал буруу.");
                        if (one("SELECT stage FROM quiz WHERE id=1").stage !== "lobby")
                            fail(409, "Сорил эхэлсэн.");
                        transaction(() => b.ids.forEach((id, i) => run("UPDATE questions SET position=? WHERE id=?", i, id)));
                        return reply(res, { ok: true });
                    }
                    if (path === '/api/admin/quiz/settings' && method === 'PUT') {
                        const b = await jsonBody(req);
                        if (one('SELECT stage FROM quiz WHERE id=1').stage !== 'lobby') fail(409, 'Тохиргоог шинэ тойргийн өмнө өөрчилнө үү.');
                        run('UPDATE quiz SET leaderboard_first=?,version=version+1 WHERE id=1', int(b.leaderboardFirst, 0, 1000));
                        return reply(res, { ok: true });
                    }
                    if (path === '/api/admin/quiz/control' && method === 'POST') {
                        gate('quiz'); const b = await jsonBody(req);
                        return reply(res, quizEngine.control(b, user));
                    }
                }
                fail(404, "Хүсэлт олдсонгүй.");
            }
            if (!["GET", "HEAD"].includes(method))
                fail(405, "Зөвшөөрөгдөөгүй үйлдэл.");
            const file = resolve(dist, "." + decodeURIComponent(path));
            if (file !== resolve(dist) && !file.startsWith(resolve(dist) + sep))
                fail(404, "Олдсонгүй.");
            let target = file;
            try {
                if (!(await stat(target)).isFile())
                    target = resolve(dist, "index.html");
            }
            catch {
                if (extname(path))
                    fail(404, "Файл олдсонгүй.");
                target = resolve(dist, "index.html");
            }
            const data = await readFile(target);
            const types = {
                ".html": "text/html; charset=utf-8",
                ".js": "text/javascript",
                ".css": "text/css",
                ".svg": "image/svg+xml",
                ".png": "image/png",
                ".woff2": "font/woff2",
            };
            res.writeHead(200, {
                "Content-Type": types[extname(target)] || "application/octet-stream",
                "Cache-Control": extname(target) === ".html" ? "no-cache" : "public, max-age=3600",
                "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
            });
            res.end(method === "HEAD" ? undefined : data);
        }
        catch (e) {
            if (!res.headersSent)
                reply(res, { error: e instanceof HttpError || e instanceof AccountError || e instanceof QuizError ? e.message : "Серверийн алдаа гарлаа." }, e.status || 500);
            else
                res.end();
            if (!e.status)
                console.error("Request failed:", e.message);
        }
    });
    return { server, store, score };
}
