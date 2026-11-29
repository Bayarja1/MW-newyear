import sharp from "sharp";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createApp, hashPassword } from "../server/app.mjs";
test("real HTTP flow: authorization, scoring, privacy, gifts and synchronized quiz", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dogdlol-test-"));
    let clock = Date.parse("2026-12-14T10:00:00+08:00");
    const app = createApp({ dataDir: dir, now: () => clock });
    const { one, all, run } = app.store;
    const password = "integration-test-only";
    const hash = await hashPassword(password);
    const admin = randomUUID();
    run("INSERT INTO users(id,username,name,role,password) VALUES(?,? ,?,'admin',?)", admin, "organizer", "Organizer", hash);
    const photo = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
    const people = [];
    for (let i = 0; i < 18; i++) {
        const id = randomUUID();
        people.push(id);
        run("INSERT INTO users(id,username,name,role,password,facts) VALUES(?,?,?,'employee',?,?)", id, "person" + i, "Person " + i, hash, JSON.stringify(["Fact number one", "Fact number two"]));
    }
    run("UPDATE users SET childhood_photo=? WHERE role='employee'", photo);
    run("UPDATE users SET branch='ub' WHERE role='employee'");
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const base = "http://127.0.0.1:" + app.server.address().port;
    let cookie = "", employeeCookie = "";
    async function request(path, method = "GET", data, as = cookie) {
        if (method === 'POST' && ['/quiz/join','/quiz/answer','/admin/quiz/control'].includes(path) && data) {
            const q = one('SELECT round_id,version FROM quiz WHERE id=1');
            data = { roundId: q.round_id, version: q.version, ...data, ...(data.choice !== undefined ? { choices: [data.choice] } : {}) };
        }
        if (method === 'POST' && ['/admin/gifts','/admin/employees'].includes(path) && data) data = { branch: 'ub', ...data };
        const upload = data instanceof Uint8Array;
        const response = await fetch(base + "/api" + path, {
            method,
            headers: {
                cookie: as,
                "X-Requested-With": "Dogdlol",
                "Content-Type": upload ? "image/png" : "application/json",
            },
            body: data === undefined ? undefined : upload ? data : JSON.stringify(data),
        });
        const result = response.headers.get("content-type")?.includes("json")
            ? await response.json()
            : await response.arrayBuffer();
        return {
            status: response.status,
            data: result,
            cookie: response.headers.get("set-cookie")?.split(";")[0],
        };
    }
    async function ok(path, method = "GET", data) {
        const r = await request(path, method, data);
        assert.ok(r.status < 300, JSON.stringify(r));
        return r.data;
    }
    try {
        assert.equal((await request("/state")).status, 401);
        const a = await request("/auth/login", "POST", { username: "organizer", password });
        assert.equal(a.status, 200);
        let adminCookie = a.cookie;
        cookie = adminCookie;
        await ok("/admin/settings", "PUT", {
            start_date: "2026-12-14",
            opening_time: "09:00",
            friday_time: "16:00",
        });
        for (let i = 0; i < 18; i++)
            await ok("/admin/gifts", "POST", {
                label: "Gift " + i,
                clue: "The first clue " + i,
                second_clue: "The second clue " + i,
            });
        clock = Date.parse("2026-12-16T10:00:00+08:00");
        adminCookie = (await request("/auth/login", "POST", { username: "organizer", password }))
            .cookie;
        employeeCookie = (await request("/auth/login", "POST", { username: "person0", password }))
            .cookie;
        cookie = employeeCookie;
        cookie = adminCookie;
        for (let i = 0; i < 10; i++)
            await ok("/admin/questions", "POST", {
                question: "Question number " + i,
                answers: ["One", "Two", "Three", "Four"],
                correct: 0,
                explanation: "The explanation",
                category: i < 5 ? "newyear" : "company",
                seconds: 20,
            });
        await ok("/admin/prepare", "POST", {});
        await ok("/admin/tasks", "PUT", { task: "quiz", open: true });
        cookie = employeeCookie;
        await ok("/quiz/join", "POST", {});
        cookie = adminCookie;
        await ok("/admin/quiz/control", "POST", { action: "start" });
        clock += 3000;
        cookie = employeeCookie;
        for (let i = 0; i < 10; i++) {
            const q = await ok("/quiz");
            assert.equal(q.question.correct, undefined);
            await ok("/quiz/answer", "POST", { id: q.question.id, choice: 0 });
            assert.equal((await request("/quiz/answer", "POST", { id: q.question.id, choice: 0 })).status, 409);
            cookie = adminCookie;
            await ok("/admin/quiz/control", "POST", { action: "reveal" });
            cookie = employeeCookie;
            assert.equal((await ok("/quiz")).question.correct, 0);
            cookie = adminCookie;
            await ok("/admin/quiz/control", "POST", { action: "next" });
            assert.equal((await ok('/quiz')).stage, 'leaderboard');
            await ok('/admin/quiz/control', 'POST', { action: 'next' });
            clock += 3000;
            cookie = employeeCookie;
        }
        assert.equal((await ok("/quiz")).score, 10000);
        assert.equal((await ok("/quiz")).stage, "final");
        assert.equal(Object.values((await ok("/state")).scores).reduce((a, b) => a + b), 200);
        clock = Date.parse("2026-12-17T10:00:00+08:00");
        adminCookie = (await request("/auth/login", "POST", { username: "organizer", password }))
            .cookie;
        employeeCookie = (await request("/auth/login", "POST", { username: "person0", password }))
            .cookie;
        cookie = employeeCookie;
        cookie = adminCookie;
        await ok("/admin/tasks", "PUT", { task: "hunt", open: false });
        cookie = employeeCookie;
        assert.equal((await request("/gifts/spin", "POST", {})).status, 403);
        clock = Date.parse("2026-12-18T16:01:00+08:00");
        adminCookie = (await request("/auth/login", "POST", { username: "organizer", password }))
            .cookie;
        employeeCookie = (await request("/auth/login", "POST", { username: "person0", password }))
            .cookie;
        cookie = employeeCookie;
        cookie = adminCookie;
        await ok("/admin/tasks", "PUT", { task: "leaderboard", open: true });
        cookie = employeeCookie;
        assert.equal((await ok("/leaderboard")).rows[0].total, 200);
        const cross = await fetch(base + "/api/auth/logout", {
            method: "POST",
            headers: { cookie, "X-Requested-With": "Dogdlol", Origin: "https://evil.example" },
        });
        assert.equal(cross.status, 403);
        const recipientCookie = cookie;
        cookie = adminCookie;
        await ok("/admin/tasks", "PUT", { task: "leaderboard", open: false });
        cookie = recipientCookie;
        assert.equal((await request("/leaderboard")).status, 403);
        assert.equal((await request("/admin/tasks", "PUT", { task: "hunt", open: true })).status, 403);
        cookie = adminCookie;
        await ok("/admin/tasks", "PUT", { task: "hunt", open: true });
        cookie = employeeCookie;
        assert.equal((await ok("/state")).access.find((a) => a.task === "hunt").open, true);
        await ok("/gifts/spin", "POST", {});
        cookie = adminCookie;
        await ok("/admin/tasks", "PUT", { task: "hunt", open: false });
        cookie = employeeCookie;
        assert.equal((await request("/gifts/spin", "POST", {})).status, 403);
        cookie = adminCookie;
        await ok("/admin/tasks", "PUT", { task: "leaderboard", open: true });
        cookie = recipientCookie;
        await ok("/auth/logout", "POST", {});
        assert.equal((await request("/state")).status, 401);
    }
    finally {
        await new Promise((r) => {
            app.server.close(r);
            app.server.closeAllConnections();
        });
        app.store.db.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
test('existing ten-person assignments migrate to five without deleting answers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dogdlol-migration-'));
    let app = createApp({ dataDir: dir });
    try {
        const s = app.store;
        for (let i = 0; i < 11; i++)
            s.run("INSERT INTO users(id,username,name,role,password) VALUES(?,?,?,'employee','unused')", 'u' + i, 'u' + i, 'Name ' + i);
        s.db.exec('ALTER TABLE users DROP COLUMN branch; ALTER TABLE gifts DROP COLUMN branch; ALTER TABLE users DROP COLUMN childhood_photo; ALTER TABLE mystery DROP COLUMN active; PRAGMA user_version=3');
        for (let i = 0; i < 10; i++)
            s.run('INSERT INTO mystery(id,player,target,position,chosen,correct) VALUES(?,?,?,?,?,?)', 'q' + i, 'u0', 'u' + (i + 1), i, i >= 8 ? 'u' + (i + 1) : null, i >= 8 ? 1 : null);
        // Undo the v5 quiz additions before rerunning all migrations from v3.
        s.run("INSERT INTO questions(id,question,answers,correct,explanation,category,seconds,position) VALUES('legacy-q','Legacy question','[\"Yes\",\"No\"]',0,'Legacy explanation','company',20,0)");
        s.run("INSERT INTO quiz_answers(user_id,question_id,choice,correct,created) VALUES('u0','legacy-q',0,1,100)");
        s.run("INSERT INTO quiz_players VALUES('u0',100)");
        s.run("UPDATE quiz SET stage='final',question_ids='[\"legacy-q\"]'");
        s.db.exec(`PRAGMA foreign_keys=OFF;
          DROP TABLE quiz_results; DROP TABLE quiz_rounds;
          ALTER TABLE quiz_answers DROP COLUMN points; ALTER TABLE quiz_answers DROP COLUMN choices;
          ALTER TABLE questions DROP COLUMN image; ALTER TABLE questions DROP COLUMN points;
          ALTER TABLE questions DROP COLUMN selection; ALTER TABLE questions DROP COLUMN correct_choices;
          ALTER TABLE quiz DROP COLUMN leaderboard_first; ALTER TABLE quiz DROP COLUMN version;
          ALTER TABLE quiz DROP COLUMN maximum; ALTER TABLE quiz DROP COLUMN started;
          ALTER TABLE quiz DROP COLUMN ready_until; ALTER TABLE quiz DROP COLUMN round_id;
          PRAGMA foreign_keys=ON;`);
        s.db.close();
        app = createApp({ dataDir: dir });
        assert.equal(app.store.all('SELECT * FROM mystery').length, 10);
        assert.equal(app.store.all('SELECT * FROM mystery WHERE active=1').length, 5);
        assert.equal(app.store.one('SELECT COUNT(*) AS n FROM mystery WHERE active=1 AND chosen IS NOT NULL').n, 2);
        assert.equal(app.score('u0').mystery, 40);
        assert.equal(app.score('u0').quiz, 100);
        assert.equal(app.store.one('SELECT points FROM quiz_answers').points, 1000);
        assert.equal(app.store.one('SELECT choices FROM quiz_answers').choices, '[0]');
        assert.equal(app.store.one('SELECT correct_choices FROM questions').correct_choices, '[0]');
        assert.deepEqual(app.store.all('PRAGMA foreign_key_check'), []);
        const { createQuiz } = await import('../server/quiz.mjs');
        const engine = createQuiz(app.store, () => Date.now(), () => true, () => {});
        assert.equal(engine.state({ id: 'u0', role: 'employee' }).score, 1000);
        assert.equal(app.store.one('SELECT COUNT(*) n FROM quiz_rounds').n, 1);
    }
    finally {
        app.store.db.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
