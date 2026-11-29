import { randomUUID } from 'node:crypto';

export class QuizError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new QuizError(status, message); };
export const multiplier = mode => ({ none: 0, standard: 1, double: 2 })[mode];
// Match Python round() in the reference Kahoot app, including .5 ties.
export function roundEven(value) {
    const n = Math.floor(value);
    return value - n === 0.5 ? n + n % 2 : Math.round(value);
}
export function speedPoints(seconds, remainingMs, mode, correct) {
    return correct ? roundEven((500 + 500 * Math.max(0, Math.min(1, remainingMs / (seconds * 1000)))) * multiplier(mode)) : 0;
}
export function createQuiz(store, now, isOpen, gate) {
    const { one, all, run, transaction } = store;
    const current = () => one('SELECT * FROM quiz WHERE id=1');
    const question = q => JSON.parse(q.question_ids)[q.position];
    const correctChoices = q => {
        const choices = JSON.parse(q.correct_choices);
        return choices.length ? choices : [q.correct];
    };
    const rawScore = id => Number(one('SELECT COALESCE(SUM(points),0) n FROM quiz_answers WHERE user_id=?', id).n);
    const grade = (points, maximum) => maximum ? Math.min(100, Math.round(points / maximum * 100)) : 0;
    function eventScore(id) {
        return Math.max(Number(one('SELECT COALESCE(MAX(grade),0) n FROM quiz_results WHERE user_id=?', id).n), grade(rawScore(id), current().maximum));
    }
    function standings(q) {
        return all(`SELECT u.id,u.name,u.department,COALESCE(SUM(a.points),0) score,p.rowid joined
            FROM quiz_players p JOIN users u ON u.id=p.user_id LEFT JOIN quiz_answers a ON a.user_id=u.id
            GROUP BY u.id ORDER BY score DESC,joined`).map((p, i) => ({ id: p.id, name: p.name, department: p.department, score: Number(p.score), rank: i + 1, grade: grade(Number(p.score), q.maximum) }));
    }
    function archive(q) {
        if (one('SELECT id FROM quiz_rounds WHERE id=?', q.round_id)) return;
        const qs = JSON.parse(q.question_ids).map(id => {
            const row = one('SELECT * FROM questions WHERE id=?', id);
            if (!row) return null;
            return { id, question: row.question, answers: JSON.parse(row.answers), correctChoices: correctChoices(row), seconds: row.seconds, points: row.points, selection: row.selection };
        });
        const rows = standings(q);
        run('INSERT INTO quiz_rounds VALUES(?,?,?,?,?,?,?)', q.round_id, q.started, now(), q.maximum, JSON.stringify(qs), JSON.stringify(rows), JSON.stringify(all('SELECT * FROM quiz_answers')));
        for (const row of rows) run('INSERT INTO quiz_results VALUES(?,?,?,?,?)', q.round_id, row.id, row.score, q.maximum, row.grade);
    }
    function advance() {
        let q = current();
        if (q.stage === 'ready' && now() >= q.ready_until) {
            run("UPDATE quiz SET stage='question',version=version+1 WHERE id=1"); q = current();
        }
        if (q.stage === 'question' && now() >= q.deadline) {
            run("UPDATE quiz SET stage='reveal',version=version+1 WHERE id=1"); q = current();
        }
        // Also archive a final round migrated from the previous schema.
        if (q.stage === 'final' && !one('SELECT id FROM quiz_rounds WHERE id=?', q.round_id)) transaction(() => archive(q));
        return q;
    }
    function state(user) {
        const q = advance(), ids = JSON.parse(q.question_ids);
        const row = question(q) ? one('SELECT * FROM questions WHERE id=?', question(q)) : null;
        const revealed = ['reveal', 'leaderboard', 'final'].includes(q.stage);
        const mine = row ? one('SELECT choices,correct,points FROM quiz_answers WHERE user_id=? AND question_id=?', user.id, row.id) : null;
        const member = !!one('SELECT user_id FROM quiz_players WHERE user_id=?', user.id);
        let safe = null;
        if (row && (isOpen('quiz') || user.role === 'admin')) {
            safe = { id: row.id, question: row.question, answers: JSON.parse(row.answers), seconds: row.seconds, category: row.category,
                selection: row.selection, points: row.points, image: row.image ? '/api/quiz/questions/' + row.id + '/image' : null };
            if (revealed) { safe.correctChoices = correctChoices(row); safe.correct = row.correct; safe.explanation = row.explanation; }
        }
        const answerRows = row ? all('SELECT choices FROM quiz_answers WHERE question_id=?', row.id) : [];
        const counts = revealed && row ? JSON.parse(row.answers).map((_, i) => answerRows.filter(a => JSON.parse(a.choices).includes(i)).length) : null;
        return { roundId: q.round_id, version: q.version, stage: q.stage, open: isOpen('quiz'), position: q.position, total: ids.length,
            deadline: q.deadline, readyUntil: q.ready_until, serverNow: now(), question: safe, choices: mine ? JSON.parse(mine.choices) : null,
            hasJoined: member, players: Number(one('SELECT COUNT(*) n FROM quiz_players').n),
            online: Number(one('SELECT COUNT(*) n FROM quiz_players WHERE seen>?', now() - 20000).n), answered: answerRows.length,
            attendance: user.role === 'admin' ? {
                total: Number(one("SELECT COUNT(*) n FROM users WHERE active=1 AND role='employee'").n),
                joined: all('SELECT u.id,u.name FROM quiz_players p JOIN users u ON u.id=p.user_id ORDER BY u.name'),
                missing: all("SELECT u.id,u.name FROM users u WHERE u.active=1 AND u.role='employee' AND NOT EXISTS(SELECT 1 FROM quiz_players p WHERE p.user_id=u.id) ORDER BY u.name")
            } : null,
            score: rawScore(user.id), maximum: q.maximum, eventScore: eventScore(user.id),
            result: revealed ? (mine ? { correct: !!mine.correct, points: mine.points } : { correct: false, points: 0 }) : null,
            counts, standings: revealed ? standings(q) : [], leaderboardFirst: q.leaderboard_first,
            showLeaderboard: !q.leaderboard_first || q.position < q.leaderboard_first,
            rounds: user.role === 'admin' ? all('SELECT id,started,finished,maximum FROM quiz_rounds ORDER BY finished DESC') : [] };
    }
    function checkRound(b, q) {
        if (b.roundId !== q.round_id) fail(409, 'Сорилын тойрог солигдсон. Дэлгэцээ шинэчилнэ үү.');
    }
    function join(user, b) {
        gate('quiz'); const q = advance(); checkRound(b, q);
        if (!one('SELECT user_id FROM quiz_players WHERE user_id=?', user.id) && q.stage !== 'lobby')
            fail(409, 'Сорил эхэлсэн. Дараагийн тойргийн хүлээлгийн өрөөнд нэгдэнэ үү.');
        if (q.stage === 'final') fail(409, 'Сорил дууссан.');
        run('INSERT INTO quiz_players VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET seen=excluded.seen', user.id, now());
        return state(user);
    }
    function answer(user, b) {
        gate('quiz'); const q = advance(); checkRound(b, q);
        if (q.stage !== 'question' || now() >= q.deadline) fail(409, 'Одоо хариулах боломжгүй.');
        const row = one('SELECT * FROM questions WHERE id=?', question(q));
        if (b.id !== row.id) fail(409, 'Асуулт солигдсон байна.');
        if (!one('SELECT user_id FROM quiz_players WHERE user_id=?', user.id)) fail(403, 'Сорилд эхлээд нэгдэнэ үү.');
        const choices = b.choices;
        const count = JSON.parse(row.answers).length;
        if (!Array.isArray(choices) || !choices.length || choices.length > count || new Set(choices).size !== choices.length || choices.some(i => !Number.isInteger(i) || i < 0 || i >= count) || (row.selection === 'single' && choices.length !== 1))
            fail(400, 'Зөвшөөрөгдсөн хариулт сонгоно уу.');
        if (one('SELECT user_id FROM quiz_answers WHERE user_id=? AND question_id=?', user.id, row.id)) fail(409, 'Хариултаа илгээсэн байна.');
        const correct = correctChoices(row);
        const matched = choices.length === correct.length && choices.every(i => correct.includes(i));
        const points = speedPoints(row.seconds, q.deadline - now(), row.points, matched);
        run('INSERT INTO quiz_answers(user_id,question_id,choice,correct,created,choices,points) VALUES(?,?,?,?,?,?,?)', user.id, row.id, choices[0], Number(matched), now(), JSON.stringify(choices), points);
        return { ok: true };
    }
    function control(b, user) {
        gate('quiz'); const q = advance(); checkRound(b, q);
        if (b.version !== q.version) fail(409, 'Сорилын төлөв өөрчлөгдсөн. Дахин оролдоно уу.');
        transaction(() => {
            if (b.action === 'start') {
                if (q.stage !== 'lobby') fail(409, 'Сорил эхэлсэн байна.');
                const qs = all('SELECT * FROM questions ORDER BY position');
                if (!qs.length) fail(400, 'Дор хаяж нэг асуулт бэлдэнэ үү.');
                if (!one('SELECT user_id FROM quiz_players LIMIT 1')) fail(400, 'Дор хаяж нэг оролцогч нэгдсэн байх ёстой.');
                const maximum = qs.reduce((sum, row) => sum + multiplier(row.points) * 1000, 0);
                run("UPDATE quiz SET stage='ready',position=0,ready_until=?,deadline=?,started=?,question_ids=?,maximum=?,version=version+1 WHERE id=1", now() + 3000, now() + 3000 + qs[0].seconds * 1000, now(), JSON.stringify(qs.map(row => row.id)), maximum);
            } else if (b.action === 'reveal') {
                if (q.stage !== 'question') fail(409, 'Идэвхтэй асуулт байхгүй.');
                run("UPDATE quiz SET stage='reveal',version=version+1 WHERE id=1");
            } else if (b.action === 'next') {
                if (!['reveal', 'leaderboard'].includes(q.stage)) fail(409, 'Эхлээд хариултыг нээнэ үү.');
                if (q.stage === 'reveal' && (!q.leaderboard_first || q.position < q.leaderboard_first)) {
                    run("UPDATE quiz SET stage='leaderboard',version=version+1 WHERE id=1");
                } else {
                    const ids = JSON.parse(q.question_ids);
                    if (q.position + 1 >= ids.length) { run("UPDATE quiz SET stage='final',version=version+1 WHERE id=1"); archive(current()); }
                    else {
                        const next = one('SELECT seconds FROM questions WHERE id=?', ids[q.position + 1]);
                        run("UPDATE quiz SET stage='ready',position=position+1,ready_until=?,deadline=?,version=version+1 WHERE id=1", now() + 3000, now() + 3000 + next.seconds * 1000);
                    }
                }
            } else if (b.action === 'finish') {
                if (!['ready','question','reveal','leaderboard'].includes(q.stage)) fail(409, 'Сорил эхлээгүй эсвэл дууссан.');
                run("UPDATE quiz SET stage='final',version=version+1 WHERE id=1"); archive(current());
            } else if (b.action === 'new') {
                if (q.stage !== 'final') fail(409, 'Эхлээд одоогийн сорилыг дуусгана уу.');
                archive(q); run('DELETE FROM quiz_answers'); run('DELETE FROM quiz_players');
                run("UPDATE quiz SET stage='lobby',position=0,deadline=0,ready_until=0,question_ids='[]',started=0,maximum=0,round_id=?,version=version+1 WHERE id=1", randomUUID());
            } else fail(400, 'Үйлдэл буруу.');
        });
        return state(user);
    }
    return { state, join, answer, control, eventScore, advance, correctChoices };
}
