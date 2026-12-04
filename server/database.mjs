import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
export function openDatabase(directory) {
    const dir = resolve(directory);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const keyFile = resolve(dir, "letters.key");
    const dbFile = resolve(dir, "dogdlol.sqlite");
    if (!existsSync(keyFile) && existsSync(dbFile))
        throw new Error("letters.key missing: restore it from your backup.");
    if (!existsSync(keyFile))
        writeFileSync(keyFile, randomBytes(32), { mode: 0o600, flag: "wx" });
    const key = readFileSync(keyFile);
    if (key.length !== 32)
        throw new Error("Invalid letters.key");
    const db = new DatabaseSync(dbFile);
    chmodSync(dbFile, 0o600);
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;`);
    if (db.prepare("PRAGMA user_version").get().user_version === 0) {
        db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
        department TEXT NOT NULL DEFAULT '', role TEXT NOT NULL CHECK(role IN ('admin','employee')),
        password TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, facts TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
      CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), start_date TEXT NOT NULL DEFAULT '',
        opening_time TEXT NOT NULL DEFAULT '09:00', friday_time TEXT NOT NULL DEFAULT '16:00', prepared INTEGER NOT NULL DEFAULT 0,
        released INTEGER NOT NULL DEFAULT 0);
      INSERT INTO settings(id) VALUES(1);
      CREATE TABLE mystery (id TEXT PRIMARY KEY, player TEXT NOT NULL REFERENCES users(id), target TEXT NOT NULL REFERENCES users(id),
        position INTEGER NOT NULL, chosen TEXT REFERENCES users(id), correct INTEGER, UNIQUE(player,target), UNIQUE(player,position));
      CREATE TABLE partners (sender TEXT PRIMARY KEY REFERENCES users(id), recipient TEXT NOT NULL UNIQUE REFERENCES users(id));
      CREATE TABLE letters (id TEXT PRIMARY KEY, sender TEXT NOT NULL REFERENCES users(id), recipient TEXT NOT NULL REFERENCES users(id),
        body TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(sender,recipient), CHECK(sender<>recipient));
      CREATE TABLE drafts (sender TEXT PRIMARY KEY REFERENCES users(id), body TEXT NOT NULL, recipient TEXT NOT NULL DEFAULT '');
      CREATE TABLE gifts (id TEXT PRIMARY KEY, label TEXT NOT NULL, clue TEXT NOT NULL, second_clue TEXT NOT NULL,
        assigned TEXT UNIQUE REFERENCES users(id), status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','clue','pending','approved','retry')),
        photo BLOB, mime TEXT, note TEXT NOT NULL DEFAULT '');
      CREATE TABLE questions (id TEXT PRIMARY KEY, question TEXT NOT NULL, answers TEXT NOT NULL, correct INTEGER NOT NULL CHECK(correct BETWEEN 0 AND 3),
        explanation TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN ('newyear','company')), seconds INTEGER NOT NULL CHECK(seconds BETWEEN 10 AND 120), position INTEGER NOT NULL);
      CREATE TABLE quiz (id INTEGER PRIMARY KEY CHECK(id=1), stage TEXT NOT NULL DEFAULT 'lobby' CHECK(stage IN ('lobby','question','reveal','final')),
        position INTEGER NOT NULL DEFAULT 0, deadline INTEGER NOT NULL DEFAULT 0, question_ids TEXT NOT NULL DEFAULT '[]');
      INSERT INTO quiz(id) VALUES(1);
      CREATE TABLE quiz_players (user_id TEXT PRIMARY KEY REFERENCES users(id), seen INTEGER NOT NULL);
      CREATE TABLE quiz_answers (user_id TEXT NOT NULL REFERENCES users(id), question_id TEXT NOT NULL REFERENCES questions(id),
        choice INTEGER NOT NULL, correct INTEGER NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(user_id,question_id));
      PRAGMA user_version=1; COMMIT;`);
    }
    if (db.prepare("PRAGMA user_version").get().user_version < 2) {
        db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE day_controls (day INTEGER PRIMARY KEY CHECK(day BETWEEN 0 AND 4), mode TEXT NOT NULL DEFAULT 'auto' CHECK(mode IN ('auto','open','closed')));
      INSERT INTO day_controls(day) VALUES(0),(1),(2),(3),(4);
      PRAGMA user_version=2; COMMIT;`);
    }
    if (db.prepare("PRAGMA user_version").get().user_version < 3) {
        db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE task_controls (task TEXT PRIMARY KEY CHECK(task IN ('mystery','hunt','letters','quiz','leaderboard')), opened INTEGER NOT NULL DEFAULT 0 CHECK(opened IN (0,1)));
      INSERT INTO task_controls SELECT 'mystery',mode='open' FROM day_controls WHERE day=0;
      INSERT INTO task_controls SELECT 'hunt',mode='open' FROM day_controls WHERE day=0;
      INSERT INTO task_controls SELECT 'letters',mode='open' FROM day_controls WHERE day=1;
      INSERT INTO task_controls SELECT 'quiz',mode='open' FROM day_controls WHERE day=2;
      INSERT INTO task_controls SELECT 'leaderboard',mode='open' FROM day_controls WHERE day=4;
      PRAGMA user_version=3; COMMIT;`);
    }
    if (db.prepare("PRAGMA user_version").get().user_version < 4) {
        db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE mystery ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1));
      UPDATE mystery SET active=0 WHERE id IN (
        SELECT id FROM (SELECT id,ROW_NUMBER() OVER(PARTITION BY player ORDER BY chosen IS NULL,position) AS rank FROM mystery) WHERE rank>5
      );
      PRAGMA user_version=4; COMMIT;`);
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 5) {
        // Rebuild the two CHECK-constrained tables without breaking existing answer FKs.
        db.exec('PRAGMA foreign_keys=OFF');
        try {
            db.exec(`BEGIN IMMEDIATE;
              CREATE TABLE questions_v5 (id TEXT PRIMARY KEY, question TEXT NOT NULL, answers TEXT NOT NULL,
                correct INTEGER NOT NULL, explanation TEXT NOT NULL, category TEXT NOT NULL,
                seconds INTEGER NOT NULL CHECK(seconds BETWEEN 5 AND 240), position INTEGER NOT NULL,
                correct_choices TEXT NOT NULL DEFAULT '[]', selection TEXT NOT NULL DEFAULT 'single' CHECK(selection IN ('single','multiple')),
                points TEXT NOT NULL DEFAULT 'standard' CHECK(points IN ('standard','double','none')), image BLOB);
              INSERT INTO questions_v5(id,question,answers,correct,explanation,category,seconds,position,correct_choices)
                SELECT id,question,answers,correct,explanation,category,seconds,position,'['||correct||']' FROM questions;
              DROP TABLE questions; ALTER TABLE questions_v5 RENAME TO questions;
              CREATE TABLE quiz_v5 (id INTEGER PRIMARY KEY CHECK(id=1), stage TEXT NOT NULL DEFAULT 'lobby'
                CHECK(stage IN ('lobby','ready','question','reveal','leaderboard','final')),
                position INTEGER NOT NULL DEFAULT 0, deadline INTEGER NOT NULL DEFAULT 0, question_ids TEXT NOT NULL DEFAULT '[]',
                round_id TEXT NOT NULL, ready_until INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL DEFAULT 0,
                maximum INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, leaderboard_first INTEGER NOT NULL DEFAULT 0);
              INSERT INTO quiz_v5(id,stage,position,deadline,question_ids,round_id,maximum)
                SELECT id,stage,position,deadline,question_ids,lower(hex(randomblob(16))),json_array_length(question_ids)*1000 FROM quiz;
              DROP TABLE quiz; ALTER TABLE quiz_v5 RENAME TO quiz;
              ALTER TABLE quiz_answers ADD COLUMN choices TEXT NOT NULL DEFAULT '[]';
              ALTER TABLE quiz_answers ADD COLUMN points INTEGER NOT NULL DEFAULT 0;
              UPDATE quiz_answers SET choices='['||choice||']',points=correct*1000;
              CREATE TABLE quiz_rounds (id TEXT PRIMARY KEY, started INTEGER NOT NULL, finished INTEGER NOT NULL,
                maximum INTEGER NOT NULL, questions TEXT NOT NULL, standings TEXT NOT NULL, answers TEXT NOT NULL);
              CREATE TABLE quiz_results (round_id TEXT NOT NULL REFERENCES quiz_rounds(id), user_id TEXT NOT NULL REFERENCES users(id),
                points INTEGER NOT NULL, maximum INTEGER NOT NULL, grade INTEGER NOT NULL, PRIMARY KEY(round_id,user_id));
              PRAGMA user_version=5; COMMIT;`);
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        finally { db.exec('PRAGMA foreign_keys=ON'); }
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 6) {
        db.exec('BEGIN IMMEDIATE; ALTER TABLE users ADD COLUMN childhood_photo BLOB; PRAGMA user_version=6; COMMIT;');
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 7) {
        db.exec("BEGIN IMMEDIATE; ALTER TABLE users ADD COLUMN branch TEXT NOT NULL DEFAULT '' CHECK(branch IN ('','ub','uvurkhangai')); ALTER TABLE gifts ADD COLUMN branch TEXT NOT NULL DEFAULT '' CHECK(branch IN ('','ub','uvurkhangai')); PRAGMA user_version=7; COMMIT;");
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 8) {
        db.exec("BEGIN IMMEDIATE; UPDATE task_controls SET opened=0 WHERE task='letters'; PRAGMA user_version=8; COMMIT;");
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 9) {
        db.exec("BEGIN IMMEDIATE; ALTER TABLE settings ADD COLUMN mystery_prepared INTEGER NOT NULL DEFAULT 0; ALTER TABLE settings ADD COLUMN hunt_prepared INTEGER NOT NULL DEFAULT 0; UPDATE settings SET mystery_prepared=prepared,hunt_prepared=prepared; PRAGMA user_version=9; COMMIT;");
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 10) {
        db.exec("BEGIN IMMEDIATE; CREATE TABLE mystery_sessions (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, started_at INTEGER NOT NULL, deadline INTEGER NOT NULL); PRAGMA user_version=10; COMMIT;");
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 11) {
        db.exec("BEGIN IMMEDIATE; ALTER TABLE settings ADD COLUMN mystery_answers_revealed INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=11; COMMIT;");
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 12) {
        db.exec("BEGIN IMMEDIATE; ALTER TABLE gifts ADD COLUMN found_location TEXT NOT NULL DEFAULT ''; PRAGMA user_version=12; COMMIT;");
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 13) {
        db.exec("BEGIN IMMEDIATE; ALTER TABLE settings ADD COLUMN countdown_at TEXT NOT NULL DEFAULT ''; PRAGMA user_version=13; COMMIT;");
    }
    if (db.prepare('PRAGMA user_version').get().user_version < 14) {
        db.exec("BEGIN IMMEDIATE; CREATE TABLE countdown_media (id INTEGER PRIMARY KEY CHECK(id=1), video BLOB, mime TEXT NOT NULL DEFAULT ''); INSERT INTO countdown_media(id) VALUES(1); PRAGMA user_version=14; COMMIT;");
    }
    const one = (sql, ...params) => db.prepare(sql).get(...params);
    const all = (sql, ...params) => db.prepare(sql).all(...params);
    const run = (sql, ...params) => db.prepare(sql).run(...params);
    const transaction = (fn) => {
        db.exec("BEGIN IMMEDIATE");
        try {
            const result = fn();
            db.exec("COMMIT");
            return result;
        }
        catch (e) {
            db.exec("ROLLBACK");
            throw e;
        }
    };
    function encrypt(text) {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
    }
    function decrypt(text) {
        const bytes = Buffer.from(text, "base64");
        const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        cipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
    }
    return { db, one, all, run, transaction, encrypt, decrypt };
}
