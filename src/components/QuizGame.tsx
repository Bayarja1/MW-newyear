import { useEffect, useRef, useState } from 'react';
import { api, type LiveQuiz, type QuizStanding } from '../api';

function Standings({ rows, final }: { rows: QuizStanding[]; final: boolean }) {
    return <section className="panel quiz-standings" aria-label={final ? 'Сорилын эцсийн дүн' : 'Сорилын онооны самбар'}>
        <h2>{final ? 'Манай шилдгүүд!' : 'Хэн тэргүүлж байна?'}</h2>
        {final ? <div className="quiz-podium">{rows.slice(0, 3).map((row, i) => <article className={`podium-place podium-${i + 1}`} key={row.id}>
            <span aria-hidden="true">{['🥇', '🥈', '🥉'][i]}</span><h3>{row.name}</h3><strong>{row.score} оноо</strong><small>{row.rank}-р байр</small>
        </article>)}</div> : null}
        <div className="table-scroll"><table><caption>Бүх оролцогчийн байр</caption><thead><tr><th>Байр</th><th>Ажилтан</th><th>Сорилын оноо</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.id}><td>{row.rank}</td><td>{row.name}</td><td>{row.score}</td></tr>)}</tbody>
        </table></div>
        {!rows.length ? <p>Оролцогч хараахан алга.</p> : null}
    </section>;
}
export function QuizAttendance({ attendance }: { attendance: NonNullable<LiveQuiz['attendance']> }) {
    return <section className="quiz-attendance" aria-live="polite">
        <div className="quiz-attendance-heading"><div><span>ОРОЛЦОО</span><h2>Сорилд нэгдсэн нь</h2></div><strong>{attendance.joined.length} / {attendance.total}<small>оролцогч</small></strong></div>
        <div className="quiz-attendance-groups">
            <div><h3>Нэгдсэн · {attendance.joined.length}</h3>{attendance.joined.length ? <ul>{attendance.joined.map(person => <li key={person.id}>{person.name}</li>)}</ul> : <p>Одоогоор хүн нэгдээгүй байна.</p>}</div>
            <div><h3>Хүлээгдэж буй · {attendance.missing.length}</h3>{attendance.missing.length ? <ul>{attendance.missing.map(person => <li key={person.id}>{person.name}</li>)}</ul> : <p>Бүх ажилтан нэгдлээ.</p>}</div>
        </div>
    </section>;
}
export function QuizGame({ isAdmin }: { isAdmin: boolean }) {
    const [snapshot, setSnapshot] = useState<{ game: LiveQuiz; received: number } | null>(null);
    const [clock, setClock] = useState(() => performance.now());
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [selected, setSelected] = useState<{ key: string; choices: number[] }>({ key: '', choices: [] });
    const sequence = useRef(0), mounted = useRef(false), acting = useRef(false);
    async function refresh() {
        const request = ++sequence.current;
        const game = await api<LiveQuiz>('/quiz');
        if (mounted.current && request === sequence.current) { setSnapshot({ game, received: performance.now() }); setError(''); }
    }
    useEffect(() => {
        mounted.current = true;
        let pending = false;
        const update = async () => {
            if (pending) return;
            pending = true;
            try { await refresh(); }
            catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : 'Сорилын төлөвийг авч чадсангүй.'); }
            finally { pending = false; }
        };
        void update();
        const poll = setInterval(() => void update(), 1000);
        const timer = setInterval(() => setClock(performance.now()), 100);
        return () => { mounted.current = false; sequence.current++; clearInterval(poll); clearInterval(timer); };
    }, []);
    const game = snapshot?.game;
    const roundId = game?.roundId, member = game?.hasJoined ?? false;
    const active = !!game?.open && game.stage !== 'final';
    useEffect(() => {
        if (!member || isAdmin || !active || !roundId) return;
        const timer = setInterval(() => {
            void api('/quiz/join', 'POST', { roundId }).catch(() => { /* The next poll restores the current round and membership. */ });
        }, 8000);
        return () => clearInterval(timer);
    }, [member, roundId, isAdmin, active]);
    async function act(action: () => Promise<unknown>) {
        if (acting.current) return;
        acting.current = true; setBusy(true); setError('');
        try { await action(); await refresh(); }
        catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : 'Алдаа гарлаа.'); }
        finally { acting.current = false; if (mounted.current) setBusy(false); }
    }
    if (!snapshot || !game) return <section className="panel empty-state">{error ? <p role="alert">{error}</p> : 'Сорилын төлөвийг ачаалж байна…'}</section>;
    const q = game.question;
    const key = game.roundId + ':' + q?.id;
    const choices = selected.key === key ? selected.choices : [];
    const deadline = game.stage === 'ready' ? game.readyUntil : game.deadline;
    const seconds = Math.max(0, Math.ceil((deadline - game.serverNow - Math.max(0, clock - snapshot.received)) / 1000));
    const canAnswer = !busy && !isAdmin && game.open && game.hasJoined && game.stage === 'question' && game.choices === null && seconds > 0;
    const revealed = ['reveal', 'leaderboard', 'final'].includes(game.stage);
    const send = (answer: number[]) => act(() => api('/quiz/answer', 'POST', { roundId: game.roundId, id: q?.id, choices: answer }));
    const control = (action: string) => act(() => api('/admin/quiz/control', 'POST', { action, roundId: game.roundId, version: game.version }));
    return <main className="quiz-shell">
        <header className="page-header"><span className="eyebrow">Хурд · Мэдлэг · Хамтын догдлол</span><h1>Ид шидийн өртөө · Шууд сорил</h1></header>
        {error ? <p className="feedback error" role="alert">{error}</p> : null}
        {!game.open ? <p className="feedback pending">Сорил одоогоор хаалттай байна.</p> : null}
        {game.stage === 'lobby' ? <section className="panel empty-state quiz-lobby-card"><h2>Бүгд бэлэн үү?</h2><p>Админ асуултыг эхлүүлнэ.</p>
            {!isAdmin ? <button className="primary" disabled={busy || member || !game.open} onClick={() => void act(() => api('/quiz/join', 'POST', { roundId: game.roundId }))}>{member ? 'Та нэгдлээ!' : 'Сорилд нэгдэх'}</button> : null}
        </section> : null}
        {isAdmin && game.attendance && game.stage !== 'final' ? <QuizAttendance attendance={game.attendance}/> : null}
        {!isAdmin && !member && game.stage !== 'lobby' && game.stage !== 'final' ? <p className="feedback pending">Энэ тойрог эхэлсэн. Дараагийн тойргийн хүлээлгийн өрөөнд нэгдэнэ үү.</p> : null}
        {q && ['ready', 'question', 'reveal'].includes(game.stage) ? <>
            <section className="question-card"><span className="eyebrow">Асуулт {game.position + 1} / {game.total} · {q.points === 'double' ? 'Давхар оноо' : q.points === 'none' ? 'Оноогүй' : 'Энгийн оноо'}</span>
                <h2>{q.question}</h2>{q.image ? <img className="quiz-question-image" src={q.image} alt="Асуултын зураг"/> : null}
                {game.stage === 'question' ? <p className="quiz-countdown" aria-live="polite">{seconds} секунд үлдлээ</p> : null}
                {game.stage === 'ready' ? <div className="quiz-ready" aria-live="polite"><strong>{seconds}</strong><p>Бэлдээрэй!</p></div> : null}
            </section>
            {game.stage !== 'ready' ? <><p>{q.selection === 'multiple' ? 'Бүх зөв хариултыг сонгоод илгээнэ үү.' : 'Нэг зөв хариултыг сонгоно уу.'}</p>
                <div className="answers">{q.answers.map((answer, i) => <button key={i} disabled={!canAnswer} aria-pressed={(game.choices ?? choices).includes(i)}
                    className={`${(game.choices ?? choices).includes(i) ? 'chosen' : ''} ${q.correctChoices?.includes(i) ? 'correct' : ''}`}
                    onClick={() => {
                        if (q.selection === 'single') void send([i]);
                        else setSelected({ key, choices: choices.includes(i) ? choices.filter(c => c !== i) : [...choices, i] });
                    }}><b>{['А','Б','В','Г','Д','Е','Ё','Ж'][i]}</b><span>{answer}</span>
                    {game.counts ? <small>{game.counts[i]} хариулт {q.correctChoices?.includes(i) ? '· Зөв' : ''}</small> : null}
                </button>)}</div>
                {q.selection === 'multiple' && game.stage === 'question' ? <button className="primary" disabled={!canAnswer || !choices.length} onClick={() => void send(choices)}>Хариу илгээх</button> : null}
                {game.stage === 'question' && game.choices !== null ? <p className="feedback success">Хариулт илгээгдлээ! Бусад оролцогчдыг хүлээж байна.</p> : null}
            </> : null}
            {game.stage === 'reveal' ? <section className="explanation"><strong>Зөв хариулт: {q.correctChoices?.map(i => q.answers[i]).join(', ')}</strong><p>{q.explanation}</p>
                {!isAdmin && member ? <p className={`quiz-result ${game.result?.correct ? 'is-correct' : 'is-wrong'}`} role="status">{game.result?.correct ? `Зөв хариуллаа! +${game.result.points} оноо` : 'Энэ удаа оноо авсангүй.'}</p> : null}
            </section> : null}
        </> : null}
        {game.stage === 'final' ? <section className="panel empty-state"><h2>Сорил дууслаа!</h2>{!isAdmin ? <><p>Таны сорилын оноо: {game.score}</p><p>Баярын хамгийн сайн оноо: {game.eventScore} / 100</p></> : null}</section> : null}
        {game.stage === 'leaderboard' || game.stage === 'final' ? <Standings rows={game.standings} final={game.stage === 'final'}/> : null}
        {isAdmin ? <div className="quiz-controls">
            {game.stage === 'lobby' ? <button className="primary" disabled={busy || !game.open || !game.players} onClick={() => void control('start')}>Эхлүүлэх</button> : null}
            {game.stage === 'question' ? <button className="primary" disabled={busy || !game.open} onClick={() => void control('reveal')}>Хариулт нээх</button> : null}
            {game.stage === 'reveal' || game.stage === 'leaderboard' ? <button className="primary" disabled={busy || !game.open} onClick={() => void control('next')}>{game.stage === 'reveal' && game.showLeaderboard ? 'Онооны самбар' : game.position + 1 === game.total ? 'Дуусгах' : 'Дараагийн асуулт'}</button> : null}
            {!['lobby','final'].includes(game.stage) ? <button className="secondary" disabled={busy || !game.open} onClick={() => { if (confirm('Одоогийн сорилыг дуусгаж дүнг хадгалах уу?')) void control('finish'); }}>Сорилыг эрт дуусгах</button> : null}
            {game.stage === 'final' ? <button className="primary" disabled={busy || !game.open} onClick={() => { if (confirm('Өмнөх дүнг хадгалаад шинэ тойрог үүсгэх үү? Оролцогчид дахин нэгдэнэ.')) void control('new'); }}>Шинэ тойрог · Дахин тоглох</button> : null}
        </div> : null}
    </main>;
}
