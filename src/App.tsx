import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, ApiError, type AppState, type AdminData, type Gift, type Scores, type TaskKey, } from "./api";
import { Brand, SantaVillage, Snowfall, Celebration, Icon, SantaFlight, SnowImp, } from "./components/Festive";
import { useDepth } from "./components/Depth";
import "./backend.css";
import { EmployeeFactsEditor } from "./components/EmployeeFactsEditor";
import { QuizAttendance, QuizGame } from "./components/QuizGame";
import { QuizQuestionEditor } from "./components/QuizQuestionEditor";
const branchLabel = (key: string) => key === 'ub' ? 'УБ' : key === 'uvurkhangai' ? 'Өвөрхангай' : 'Салбар сонгоогүй';
const branchOptions = <><option value="">Салбар сонгох</option><option value="ub">УБ</option><option value="uvurkhangai">Өвөрхангай</option></>;
type Page = "home" | "mystery" | "hunt" | "quiz" | "leaderboard" | "admin" | "profile";
const nav: {
    id: Page;
    label: string;
    icon: string;
}[] = [
    { id: "home", label: "Нүүр", icon: "⌂" },
    { id: "mystery", label: "Энэ хэн бэ?", icon: "?" },
    { id: "hunt", label: "Бэлгийн эрэл", icon: "◇" },
    { id: "quiz", label: "Сорил", icon: "◆" },
    { id: "leaderboard", label: "Оноо", icon: "♛" },
    { id: "admin", label: "Удирдлага", icon: "⚙" },
];
const total = (s: Scores) => s.mystery + s.gift + s.quiz;
const scoreText = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(2);
const tasks: {
    id: TaskKey;
    label: string;
    detail: string;
    points: string;
}[] = [
    {
        id: "mystery",
        label: "Энэ хэн бэ?",
        detail: "Хоёр баримт · бүх хамтрагч · 20 минут",
        points: "100 хүртэл оноо",
    },
    {
        id: "hunt",
        label: "Бэлгийн эрэл",
        detail: "Хүрдээ эргүүл · Бэлгээ ол",
        points: "100 хүртэл оноо",
    },
    {
        id: "quiz",
        label: "Шинэ жилийн сорил",
        detail: "Хамтдаа тоглох шууд сорил",
        points: "100 хүртэл оноо",
    },
    {
        id: "leaderboard",
        label: "Ид шидийн тайлал",
        detail: "Гурван даалгаврын нийт оноо",
        points: "Нийт 300 оноо",
    },
];
const taskOpen = (state: AppState, key: TaskKey) => state.access.some((a) => a.task === key && a.open);
const visiblePage = (state: AppState, page: Page) => page === "home" ||
    page === "profile" ||
    (page === "mystery" && !!state.settings.mysteryAnswersRevealed) ||
    (page === "admin"
        ? state.me.role === "admin"
        : state.me.role === "admin" ||
            taskOpen(state, page as TaskKey));
function GiftCountdown({ targetAt, videoReady }: { targetAt: string; videoReady: boolean }) {
    const [now, setNow] = useState(Date.now());
    const [opened, setOpened] = useState(false);
    useEffect(() => {
        const id = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, []);
    useEffect(() => {
        if (!opened) return;
        const close = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpened(false);
        };
        window.addEventListener("keydown", close);
        return () => window.removeEventListener("keydown", close);
    }, [opened]);
    const target = Date.parse(`${targetAt}:00+08:00`);
    if (!targetAt || !Number.isFinite(target))
        return null;
    const remaining = Math.max(0, target - now);
    if (remaining === 0)
        return (<div className="gift-reveal">
          <button className="primary" disabled={!videoReady} onClick={() => setOpened(true)}>{videoReady ? "Нээх" : "Бичлэг оруулаагүй"}</button>
          {opened && createPortal(<div className="video-modal-backdrop" role="presentation" onMouseDown={event => {
              if (event.target === event.currentTarget) setOpened(false);
          }}>
            <section className="video-modal" role="dialog" aria-modal="true" aria-label="Тайлалын бичлэг">
              <button className="video-modal-close" aria-label="Хаах" onClick={() => setOpened(false)}>×</button>
              <video className="gift-reveal-video" src="/api/countdown/video" controls autoPlay playsInline/>
            </section>
          </div>, document.body)}
        </div>);
    const values: [number, string][] = [
        [Math.floor(remaining / 86400000), "өдөр"],
        [Math.floor(remaining / 3600000) % 24, "цаг"],
        [Math.floor(remaining / 60000) % 60, "мин"],
        [Math.floor(remaining / 1000) % 60, "сек"],
    ];
    return (<div className="gift-countdown" role="timer" aria-label="Баярын тайлал хүртэл үлдсэн хугацаа">
      <div>{values.map(([value, label]) => <span key={label}><strong>{String(value).padStart(2, "0")}</strong><em>{label}</em></span>)}</div>
    </div>);
}
function Header({ eyebrow, title, intro }: {
    eyebrow: string;
    title: string;
    intro: string;
}) {
    return (<header className="page-header">
      <span className="eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      <p>{intro}</p>
    </header>);
}
function Empty({ children }: {
    children: ReactNode;
}) {
    return <section className="panel empty-state">{children}</section>;
}
function useAction() {
    const [busy, setBusy] = useState(false), [error, setError] = useState("");
    const run = async (fn: () => Promise<void>) => {
        if (busy)
            return;
        setBusy(true);
        setError("");
        try {
            await fn();
        }
        catch (e) {
            setError(e instanceof Error ? e.message : "Алдаа гарлаа.");
        }
        finally {
            setBusy(false);
        }
    };
    return { busy, error, run };
}
function ErrorNote({ message }: {
    message: string;
}) {
    return message ? (<p className="feedback error" role="alert">
      {message}
    </p>) : null;
}
function Login({ onLogin }: {
    onLogin: () => Promise<void>;
}) {
    const { busy, error, run } = useAction();
    return (<main className="login-layout">
      <section>
        <Brand />
        <h1>
          Ид шидийн өртөөндөө
          <br />
          <em>тавтай морил.</em>
        </h1>
        <p>Хамт олны баярын долоо хоног.</p>
        <SantaVillage />
      </section>
      <form className="panel login-panel" onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void run(async () => {
                await api("/auth/login", "POST", Object.fromEntries(f));
                await onLogin();
            });
        }}>
        <span className="eyebrow">Зөвхөн ажилтнуудад</span>
        <h2>Нэвтрэх</h2>
        <label>
          Нэвтрэх нэр
          <input name="username" autoComplete="username" required maxLength={80}/>
        </label>
        <label>
          Нууц үг
          <input name="password" type="password" autoComplete="current-password" required maxLength={128}/>
        </label>
        <ErrorNote message={error}/>
        <button className="primary wide" disabled={busy}>
          {busy ? "Нэвтэрч байна…" : "Нэвтрэх →"}
        </button>
        <p>Нэвтрэх эрхээ зохион байгуулагчаас авна уу.</p>
      </form>
    </main>);
}
function Home({ state, navigate }: {
    state: AppState;
    navigate: (p: Page) => void;
}) {
    const available = tasks.filter((t) => taskOpen(state, t.id));
    return (<main>
      <SantaFlight />
      <SnowImp />
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">Шинэ жилийн догдлолын долоо хоног</span>
          <h1>
            Энэ долоо хоногт
            <br />
            <em>ид шидийг</em> хамтдаа бүтээе.
          </h1>
          <p className="hero-greeting">Сайн уу, {state.me.name}!</p>
          <div className="hero-stats">
            <div className="stat">
              <small>Миний оноо</small>
              <strong>{scoreText(total(state.scores))} / 300</strong>
            </div>
            <div className="stat">
              <small>Оролцогчид</small>
              <strong>{state.employees.length} оролцогч</strong>
            </div>
            <div className="stat">
              <small>Нээлттэй таск</small>
              <strong>{available.length} үйл ажиллагаа</strong>
            </div>
          </div>
          {available.length > 0 && (<button className="primary" onClick={() => navigate(available[0].id)}>
              Миний үйл ажиллагаа <Icon name="arrow"/>
            </button>)}
        </div>
        <SantaVillage />
      </section>
      <section className="section-wrap">
        <Header eyebrow="Ид шидийн өртөө" title="Нээлттэй үйл ажиллагаанууд" intro="Зохион байгуулагчийн нээсэн таскуудад оролцоорой."/>
        {!available.length && (<Empty>Одоогоор нээлттэй таск алга. Зохион байгуулагчийн нээлтийг хүлээнэ үү.</Empty>)}
        <div className="doors">
          {available.map((t, i) => (<div className="door current" key={t.id}>
              <span className="door-day">НЭЭЛТТЭЙ</span>
              <b className="door-date">0{i + 1}</b>
              <span className="door-copy">
                <strong>{t.label}</strong>
                <small>{t.detail}</small>
              </span>
              <button className="secondary" onClick={() => navigate(t.id)}>
                Орох →
              </button>
              <span className="door-points">{t.points}</span>
            </div>))}
        </div>
        <section className="community-card panel" aria-label="Бэлгийн хамтын явц">
          <div>
            <span className="eyebrow">ХАМТЫН ИД ШИД</span>
            <h2>{state.giftProgress.approved ? `${state.giftProgress.approved} баярын гэрэл аслаа` : 'Баярын гэрлээ хамт асаая'}</h2>
            <p>Бэлгээ олсон зургаа илгээж, баталгаажуулах бүрд нэг гэрэл асна.</p>
            <div className="progress-label"><strong>{state.giftProgress.approved} / {state.giftProgress.total} бэлэг баталгаажсан</strong></div>
            <div className="progress"><i style={{ width: `${state.giftProgress.total ? state.giftProgress.approved / state.giftProgress.total * 100 : 0}%` }}/></div>
            {state.giftProgress.total > 0 && state.giftProgress.approved === state.giftProgress.total && <div className="success-note">Бүх бэлэг олдож баталгаажлаа. Баярын ид шид бүрдлээ!</div>}
          </div>
          <div className="community-visuals">
            <div className="community-stars" aria-label={`${state.giftProgress.approved} гэрэл ассан`}>
              {Array.from({ length: state.giftProgress.total }, (_, i) => <span key={i} className={i < state.giftProgress.approved ? 'lit' : ''}>✦</span>)}
            </div>
            {state.giftProgress.total > 0 && state.giftProgress.approved === state.giftProgress.total && <GiftCountdown targetAt={state.settings.countdown_at} videoReady={state.settings.countdownVideoReady}/>} 
          </div>
        </section>
      </section>
    </main>);
}
function Mystery({ state, refresh }: {
    state: AppState;
    refresh: () => Promise<void>;
}) {
    const [query, setQuery] = useState(""), [chosen, setChosen] = useState(""), [result, setResult] = useState<boolean | null>(null);
    const [session, setSession] = useState<{ deadline: number; offset: number } | null>(null);
    const [sessionError, setSessionError] = useState("");
    const [clock, setClock] = useState(Date.now());
    const [finalScoreReady, setFinalScoreReady] = useState(false);
    const { busy, error, run } = useAction();
    const [activeId, setActiveId] = useState(() => state.mystery.find((q) => q.chosen === null)?.id);
    const current = state.mystery.find((q) => q.id === activeId);
    const answered = state.mystery.filter((q) => q.chosen !== null).length;
    const mysteryOpen = taskOpen(state, "mystery");
    const sessionDeadline = useRef<number | null>(null);
    useEffect(() => {
        if (state.settings.mysteryAnswersRevealed || !mysteryOpen) {
            setSession(null);
            sessionDeadline.current = null;
            return;
        }
        let live = true;
        const syncSession = () => void api<{ deadline: number; serverNow: number }>("/mystery/session").then(value => {
            if (!live) return;
            if (sessionDeadline.current !== value.deadline) {
                sessionDeadline.current = value.deadline;
                setFinalScoreReady(false);
            }
            setSession({ deadline: value.deadline, offset: value.serverNow - Date.now() });
            setSessionError("");
        }).catch(e => { if (live) setSessionError(e instanceof Error ? e.message : "Хугацаа эхлүүлж чадсангүй."); });
        syncSession();
        const poll = window.setInterval(syncSession, 5000);
        return () => { live = false; clearInterval(poll); };
    }, [state.settings.mysteryAnswersRevealed, mysteryOpen]);
    useEffect(() => {
        if (state.mystery.length && !state.mystery.some((q) => q.id === activeId)) {
            setActiveId(state.mystery.find((q) => q.chosen === null)?.id);
            setChosen("");
            setResult(null);
        }
    }, [state.mystery, activeId]);
    useEffect(() => {
        const interval = window.setInterval(() => setClock(Date.now()), 1000);
        return () => window.clearInterval(interval);
    }, []);
    const remaining = session ? Math.max(0, session.deadline - (clock + session.offset)) : null;
    const secondsLeft = remaining === null ? null : Math.ceil(remaining / 1000);
    const expired = secondsLeft === 0;
    useEffect(() => { if (expired) void refresh().then(() => setFinalScoreReady(true)); }, [expired]);
    const answerKey = state.settings.mysteryAnswersRevealed ? <ol className="mystery-answer-key">{state.mystery.map((item, index) => <li className="mystery-answer-card" key={item.id}>
      <b className="mystery-answer-number">{String(index + 1).padStart(2, '0')}</b>
      {item.photo && <img src={item.photo} alt={`${item.targetName} · бага насны зураг`}/>}
      <div className="mystery-answer-content">
        <h3>{item.targetName}</h3>
        <strong>Баримтууд</strong>
        <ol>{item.facts.map((fact, factIndex) => <li key={factIndex}>{fact}</li>)}</ol>
        <p>{item.chosen ? `Таны сонголт: ${state.employees.find(person => person.id === item.chosen)?.name ?? '—'}` : 'Хариулаагүй'}</p>
      </div>
    </li>)}</ol> : null;
    if (!state.mystery.length)
        return <Empty>Зохион байгуулагч ажилтнуудын баримтыг бэлдэж байна.</Empty>;
    if (state.settings.mysteryAnswersRevealed)
        return (<main className="page-shell"><Header eyebrow="Зөв хариу нээгдлээ" title="Энэ хэн бэ? · хариу" intro={`Зөв таасан нь ${state.mysteryResult?.correct ?? 0} / ${state.mysteryResult?.total ?? state.mystery.length} · Таны дүн ${scoreText(state.scores.mystery)} / 100 оноо`}/><section className="panel empty-state">{answerKey}</section></main>);
    if (!current)
        return (<Empty>
        <h2>Бүх {state.mystery.length} таавраа бөглөж дууслаа!</h2>
        <p>Зөв таасан нь: <strong>{state.mysteryResult?.correct ?? 0} / {state.mysteryResult?.total ?? state.mystery.length}</strong></p>
        <p>Таны оноо: {scoreText(state.scores.mystery)} / 100</p>
        {answerKey}
      </Empty>);
    if (expired)
        return (<main className="page-shell">
          <Header eyebrow="Даалгавар дууслаа" title="20 минут дууслаа" intro="Хариултыг илгээх хугацаа хаагдсан."/>
          <section className="panel empty-state"><h2>Таны дүн</h2>{finalScoreReady ? <><p>Зөв таасан нь: <strong>{state.mysteryResult?.correct ?? 0} / {state.mysteryResult?.total ?? state.mystery.length}</strong></p><p className="score-display">{scoreText(state.scores.mystery)} / 100 оноо</p></> : <p>Оноог тооцоолж байна…</p>}<p>Аль ажилтан ямар case байсан зөв хариуг зохион байгуулагч нээсний дараа харуулна.</p>{answerKey}</section>
        </main>);
    return (<main className="page-shell">
      <Header eyebrow="100 хүртэл оноо · 20 минут" title="Энэ хэн бэ?" intro="Бага насны зураг, хоёр баримтаар бусад бүх ажилтныг нэг нэг удаа таагаарай."/>
      <div className="game-layout">
        <section className="mystery-card">
          <div className="card-top">
            <span>Асуулт {state.mystery.findIndex((q) => q.id === current.id) + 1} / {state.mystery.length}</span>
            <span>Зөв бүр {scoreText(100 / state.mystery.length)} оноо · {secondsLeft === null ? 'Хугацаа эхэлж байна…' : `Үлдсэн ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`}</span>
          </div>
          <div className="detective">
            <div className="silhouette">
              <span>?</span>
            </div>
            <h2>Би хэн бэ?</h2>
          </div>
          {current.photo && <img className="childhood-photo" src={current.photo} alt="Бага насны зураг"/>}
          <ol className="facts">
            {current.facts.map((f, i) => (<li key={i}>
                <b>0{i + 1}</b>
                <span>{f}</span>
              </li>))}
          </ol>
        </section>
        <section className="answer-panel panel">
          <div className="progress-label">
            <strong>{answered} / {state.mystery.length} хариулсан</strong>
          </div>
          <input placeholder="Ажилтан хайх" value={query} onChange={(e) => setQuery(e.target.value)}/>
          <div className="employee-list">
            {state.employees
            .filter((p) => p.id !== state.me.id && p.name.toLowerCase().includes(query.toLowerCase()))
            .map((p) => (<button key={p.id} className={chosen === p.id ? "selected" : ""} onClick={() => setChosen(p.id)} disabled={busy || result !== null || expired}>
                  <span className="avatar">{p.name[0]}</span>
                  <span>
                    <strong>{p.name}</strong>

                  </span>
                </button>))}
          </div>
          <ErrorNote message={error || sessionError}/>
          {expired && <p className="feedback error">20 минут дууслаа. Хариулт илгээх хугацаа хаагдсан.</p>}
          {result !== null ? (<>
              <p className="feedback success">Хариулт бүртгэгдлээ.</p>
              <p>Нийт оноо даалгавар дууссаны дараа харагдана.</p>
              <button className="primary" onClick={() => void run(async () => {
                setActiveId(state.mystery.find((q) => q.chosen === null && q.id !== activeId)?.id);
                await refresh();
                setChosen("");
                setQuery("");
                setResult(null);
            })}>
                Дараагийн асуулт →
              </button>
            </>) : (<button className="primary wide" disabled={!chosen || busy || !session || !!sessionError || expired || !taskOpen(state, "mystery")} onClick={() => void run(async () => {
                const r = await api<{ completed: boolean }>("/mystery/answer", "POST", {
                    id: current.id,
                    chosen,
                });
                if (r.completed) {
                    await refresh();
                    setActiveId(undefined);
                } else setResult(true);
            })}>
              Хариултаа илгээх
            </button>)}
        </section>
      </div>
    </main>);
}
function Hunt({ state, refresh }: {
    state: AppState;
    refresh: () => Promise<void>;
}) {
    const [spinning, setSpinning] = useState(false), [second, setSecond] = useState(false), [file, setFile] = useState<File | null>(null), [preview, setPreview] = useState(""), [location, setLocation] = useState("");
    const { busy, error, run } = useAction();
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!file) {
            setPreview("");
            return;
        }
        const url = URL.createObjectURL(file);
        setPreview(url);
        return () => URL.revokeObjectURL(url);
    }, [file]);
    const gift = state.gift;
    useEffect(() => setLocation(gift?.found_location || ""), [gift?.id, gift?.found_location]);
    return (<main className="page-shell">
      <Header eyebrow="100 хүртэл оноо" title="Нуугдсан бэлгийн эрэл" intro="Өөрийн салбарын бэлгээс хүн бүрт давтагдашгүй нэг бэлэг онооно."/>
      <div className="hunt-layout">
        <section className="wheel-wrap panel">
          <div className="wheel-pointer"/>
          <div className={`wheel ${spinning ? "spinning" : ""}`}>
            <div className="wheel-lines"/>
            <div className="wheel-center">
              <Icon name="spark" size={28}/>
              <span>Ид шидийн өртөө</span>
            </div>
          </div>
          <button className="primary" disabled={busy || !!gift || !taskOpen(state, "hunt")} onClick={() => void run(async () => {
            setSpinning(true);
            try {
                await api("/gifts/spin", "POST", {});
                await new Promise((r) => setTimeout(r, 3300));
                await refresh();
            }
            finally {
                setSpinning(false);
            }
        })}>
            {spinning ? "Сэжүүр сонгож байна…" : gift ? "Эрх ашиглагдсан" : "Хүрдийг эргүүлэх"}
          </button>
          <small>Хүн бүр нэг бэлэгтэй үлдэнэ.</small>
        </section>
        <section className="clue-card panel">
          <ErrorNote message={error}/>
          {!gift ? (<div className="empty-clue">
              <h2>Таны сэжүүр энд нээгдэнэ</h2>
              <p>Хүрдээ эргүүлсний дараа бэлгээ хайгаарай.</p>
            </div>) : (<>
              <span className="eyebrow">{gift.label}</span>
              <h2>“{gift.clue}”</h2>
              <button className="secondary" onClick={() => setSecond(true)} disabled={second}>
                Хоёр дахь сэжүүр авах
              </button>
              {second && <p className="second-clue">{gift.second_clue}</p>}
              <p className="no-penalty">Нэмэлт сэжүүр авахад оноо хасагдахгүй.</p>
              {(preview || gift.photo) && (<div className="photo-preview">
                  <img src={preview || gift.photo!} alt="Бэлгийн нотлох зураг"/>
                </div>)}
              {["clue", "retry"].includes(gift.status) && (<>
                  <label className="gift-location-field">Бэлэг олсон газар
                    <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Жишээ: жижиг гацуурын орой" maxLength={200} required/>
                  </label>
                  <button className="upload-box" onClick={() => input.current?.click()}>
                    <Icon name="camera" size={28}/>
                    <strong>{file ? "Зургаа солих" : "Бэлгийн зураг нэмэх"}</strong>
                    <small>Олсон газрын нэр, зургаа хамт илгээнэ үү · JPG, PNG, WebP · 5 MB хүртэл</small>
                  </button>
                  <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" hidden onChange={(e) => setFile(e.target.files?.[0] || null)}/>
                  <button className="primary wide" disabled={!file || !location.trim() || busy || !taskOpen(state, "hunt")} onClick={() => void run(async () => {
                    if (file) {
                        await api(`/gifts/${gift.id}/photo?location=${encodeURIComponent(location.trim())}`, "POST", file);
                        setFile(null);
                        setLocation("");
                        await refresh();
                    }
                })}>
                    Байршил, зургаа илгээх
                  </button>
                </>)}
              {gift.status === "pending" && (<p className="feedback pending">
                  Зургийг шалгаж байна. Баталсны дараа 100 оноо нэмэгдэнэ.
                </p>)}
              {gift.status === "approved" && (<p className="feedback success">Бэлэг баталгаажлаа! +100 оноо</p>)}
              {gift.status === "retry" && (<p className="feedback error">Дахин зураг хүссэн: {gift.note}</p>)}
            </>)}
        </section>
      </div>
    </main>);
}
function Leaderboard({ state }: {
    state: AppState;
}) {
    const [rows, setRows] = useState<(Scores & {
        id: string;
        name: string;
        department: string;
        total: number;
    })[]>([]), [error, setError] = useState("");
    useEffect(() => {
        if (!state.released)
            return;
        let live = true, pending = false;
        const update = async () => {
            if (pending) return;
            pending = true;
            try {
                const r = await api<{ rows: typeof rows }>("/leaderboard");
                if (live) { setRows(r.rows); setError(''); }
            } catch (e) {
                if (live) setError(e instanceof Error ? e.message : 'Онооны самбарыг авч чадсангүй.');
            } finally { pending = false; }
        };
        void update();
        const timer = setInterval(() => void update(), 5000);
        return () => { live = false; clearInterval(timer); };
    }, [state.released]);
    if (!state.released)
        return (<Empty>
        <h2>Онооны самбарыг зохион байгуулагч нээнэ.</h2>
        <p>Таны одоогийн оноо: {scoreText(total(state.scores))} / 300</p>
      </Empty>);
    return (<main className="page-shell">
      <Header eyebrow="Нууц тайлагдлаа" title="Идэвхтэй оролцсонд баярлалаа" intro="Гурван даалгаврын эцсийн оноо, байрлалаа эндээс харна уу."/>
      <ErrorNote message={error}/>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {["Байр", "Ажилтан", "Энэ хэн бэ?", "Бэлэг", "Сорил", "Нийт"].map((s) => (<th key={s}>{s}</th>))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (<tr key={r.id} className={r.id === state.me.id ? "mine" : ""}>
                <td>{rows.findIndex((x) => x.total === r.total) + 1}</td>
                <td>{r.name}</td>
                <td>{scoreText(r.mystery)}</td>
                <td>{r.gift}</td>
                <td>{r.quiz}</td>
                <td>
                  <b>{scoreText(r.total)} / 300</b>
                </td>
              </tr>))}
          </tbody>
        </table>
      </div>
      {!rows.length && !error && <Empty>Оролцогч бүртгэгдээгүй байна.</Empty>}
    </main>);
}
function Admin({ refreshApp, openQuiz, }: {
    refreshApp: () => Promise<void>;
    openQuiz: () => void;
}) {
    const [data, setData] = useState<AdminData | null>(null), [tab, setTab] = useState("Тойм"), [editing, setEditing] = useState<{
        type: "employee" | "facts" | "gift" | "question" | "password";
        id?: string;
    } | null>(null), [notice, setNotice] = useState("");
    const [syncError, setSyncError] = useState('');
    const [credentials, setCredentials] = useState('');
    const [importCsv, setImportCsv] = useState('');
    const [countdownVideo, setCountdownVideo] = useState<File | null>(null);
    const [archivedRound, setArchivedRound] = useState<{ id: string; standings: import('./api').QuizStanding[] } | null>(null);
    const loadSequence = useRef(0);
    const { busy, error, run } = useAction();
    const load = useCallback(async () => {
        const sequence = ++loadSequence.current;
        const value = await api<AdminData>("/admin/data");
        if (sequence === loadSequence.current) setData(value);
    }, []);
    useEffect(() => {
        let live = true, pending = false;
        const update = async () => {
            if (pending) return;
            pending = true;
            try { await load(); if (live) setSyncError(''); }
            catch (e) { if (live) setSyncError(e instanceof Error ? e.message : 'Удирдлагын мэдээллийг авч чадсангүй.'); }
            finally { pending = false; }
        };
        void update();
        const timer = setInterval(() => void update(), 5000);
        return () => { live = false; loadSequence.current++; clearInterval(timer); };
    }, [load]);
    const reload = async () => {
        await load();
        await refreshApp();
    };
    if (!data)
        return (<Empty>
        <ErrorNote message={error || syncError}/>
        <p>Удирдлагыг ачаалж байна…</p>
      </Empty>);
    const people = data.employees.filter((p) => p.role === "employee");
    const registrationLocked = data.registrationLocked;
    const chosen = editing?.id;
    const employee = people.find((p) => p.id === chosen);
    const gift = data.gifts.find((p) => p.id === chosen);
    const question = data.questions.find((p) => p.id === chosen);
    const pending = data.gifts.filter((g) => g.status === "pending");
    const mysteryGroups = new Map<string, AdminData["mysteryAnswers"]>();
    for (const answer of data.mysteryAnswers) {
        const group = mysteryGroups.get(answer.player) ?? [];
        group.push(answer);
        mysteryGroups.set(answer.player, group);
    }
    function formSave(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.currentTarget));
        void run(async () => {
            if (!editing)
                return;
            if (editing.type === "employee")
                await api("/admin/employees", "POST", f);
            if (editing.type === "password") {
                await api("/admin/employees/" + chosen + "/password", "POST", f);
                setNotice("Нууц үг шинэчлэгдлээ. Ажилтанд хувиар дамжуулна уу.");
            }
            if (editing.type === "gift")
                await api("/admin/gifts" + (chosen ? "/" + chosen : ""), chosen ? "PUT" : "POST", f);
            setEditing(null);
            await reload();
        });
    }
    return (<main className="admin-shell">
      <Header eyebrow="Зохион байгуулагч" title="Баярын удирдлага" intro="Бодит ажилтнууд, контент, оноо болон баталгаажуулалтыг удирдана."/>
      <div className="admin-tabs">
        {["Тойм", "Ажилтнууд", "Сорил", "Бэлгүүд", "Нээлт", "Тохиргоо"].map((t) => (<button key={t} className={t === tab ? "active" : ""} onClick={() => {
                setTab(t);
                setEditing(null);
            }}>
            {t}
          </button>))}
      </div>
      <ErrorNote message={error || syncError}/>
      {notice && (<p className="feedback success" role="status">
          {notice}
        </p>)}
      {editing && (<section className="panel admin-card">
          <div className="card-title">
            <h2>
              {editing.type === "employee"
                ? "Ажилтан нэмэх"
                : editing.type === "facts"
                    ? "Нэр, 2 баримт, бага насны зураг"
                    : editing.type === "password"
                        ? "Нууц үг шинэчлэх"
                        : editing.type === "gift"
                            ? "Бэлэг ба сэжүүр"
                            : "Сорилын асуулт"}
            </h2>
            <button className="secondary" onClick={() => setEditing(null)}>
              Хаах
            </button>
          </div>
          {editing.type === 'question' ? <QuizQuestionEditor key={chosen || 'new-question'} question={question} busy={busy} onSave={async values => {
              await api('/admin/questions' + (chosen ? '/' + chosen : ''), chosen ? 'PUT' : 'POST', values);
              setEditing(null); await reload();
          }}/> : editing.type === 'facts' && employee ? <EmployeeFactsEditor key={employee.id} employee={employee} onSave={async values => {
              await api('/admin/employees/' + employee.id, 'PUT', values);
              setEditing(null); await reload();
          }}/> : <form key={editing.type + chosen} className="question-form" onSubmit={formSave}>
            {editing.type === "employee" && (<>
                <label>Салбар<select name="branch" required defaultValue="">{branchOptions}</select></label>
                <label>
                  Нэр
                  <input name="name" required minLength={2} maxLength={100}/>
                </label>
                <label>
                  Нэвтрэх нэр
                  <input name="username" required minLength={3} maxLength={80}/>
                </label>
                <label>
                  Эхний нууц үг
                  <input name="password" type="password" minLength={10} maxLength={128} autoComplete="new-password" required/>
                </label>
              </>)}
            {editing.type === "password" && (<label>
                Шинэ нууц үг
                <input name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128}/>
              </label>)}
            {editing.type === "gift" && (<>
                <label>Салбар<select name="branch" required defaultValue={gift?.branch || ''}>{branchOptions}</select></label>
                <label>
                  Бэлгийн дугаар / нэр
                  <input name="label" defaultValue={gift?.label} required maxLength={100}/>
                </label>
                <label>
                  Эхний сэжүүр
                  <textarea name="clue" defaultValue={gift?.clue} required minLength={5} maxLength={500}/>
                </label>
                <label>
                  Хоёр дахь сэжүүр
                  <textarea name="second_clue" defaultValue={gift?.second_clue} required minLength={5} maxLength={500}/>
                </label>
              </>)}
            <button className="primary" disabled={busy}>
              Хадгалах
            </button>
          </form>}
        </section>)}
      {tab === "Тойм" && (<>
          <div className="admin-stats">
            <div className="stat">
              <small>Нийт ажилтан</small>
              <strong>{people.length}</strong>
            </div>
            <div className="stat">
              <small>Баримт, зураг бүрэн</small>
              <strong>
                {people.filter((p) => p.facts.length === 2 && p.photo).length} / {people.length}
              </strong>
            </div>
            <div className="stat">
              <small>Шалгах зураг</small>
              <strong>{pending.length}</strong>
            </div>
            <div className="stat">
              <small>Quiz асуулт</small>
              <strong>{data.questions.length}</strong>
            </div>
          </div>
          <section className="panel admin-card">
            <h2>Салбарын бэлгийн бүрдэл</h2>
            {['ub', 'uvurkhangai'].map(branch => <p key={branch}>{branchLabel(branch)}: {people.filter(p => p.branch === branch).length} ажилтан · {data.gifts.filter(g => g.branch === branch).length} бэлэг</p>)}
            <p>Салбар сонгоогүй: {people.filter(p => !p.branch).length} ажилтан · {data.gifts.filter(g => !g.branch).length} бэлэг</p>
          </section>
          <section className="panel admin-card">
            <h2>“Энэ хэн бэ?” бэлтгэх</h2>
            <p>Ажилтан бүрийн 2 баримт, бага насны зураг шаардлагатай. Бэлтгэхэд хүн бүрт өөрөөс нь бусад ажилтан бүрийг давталгүй таах асуулт онооно. Даалгаврыг эхлүүлснээс хойш 20 минутын хугацаатай бөгөөд зөв хариулт бүр тухайн асуултын тооноос хамаарч 100 оноог хувааж олгоно. Бэлгийн эрэл, сорилд нөлөөлөхгүй.</p>
            <p>{data.settings.mysteryPrepared ? 'Бэлтгэгдсэн · хүн бүр бусад бүх ажилтныг давталгүй таана. Даалгаврыг эхлүүлснээс хойш 20 минутын хугацаатай.' : 'Бэлтгэхэд бэлэн эсэх: ' + people.length + ' ажилтан · хүн бүр бусад ажилтан бүрийг нэг нэг удаа таана. Нийт 100 оноо, 20 минутын хугацаатай.'}</p>
            <button className="primary" disabled={busy || !!data.settings.mysteryPrepared} onClick={() => void run(async () => {
                if (!confirm('“Энэ хэн бэ?” тоглоомын асуултын оноолтыг үүсгэх үү?')) return;
                await api('/admin/prepare/mystery', 'POST', {}); await reload();
            })}>{data.settings.mysteryPrepared ? 'Бэлтгэгдсэн' : 'Энэ тоглоомыг бэлтгэх'}</button>
            <button className="secondary" disabled={busy || !data.settings.mysteryPrepared} onClick={() => void run(async () => {
                if (!confirm('“Энэ хэн бэ?”-ийн бэлтгэлийг цуцалж, баримт болон зургийг засах уу? Хариулт өгсөн бол цуцлах боломжгүй.')) return;
                await api('/admin/unprepare/mystery', 'POST', {}); await reload();
            })}>Бэлтгэлийг цуцлах</button>
          </section>
          <section className="panel admin-card">
            <h2>“Бэлгийн эрэл” бэлтгэх</h2>
            <p>УБ, Өвөрхангай салбарын ажилтан болон бэлгийг тус тусад нь шалгана. Салбар бүрийн ажилтан бүрт дор хаяж нэг бэлэг байх шаардлагатай. Бусад тоглоомын тохиргоо хэвээр үлдэнэ.</p>
            <p>{data.settings.huntPrepared ? 'Бэлтгэгдсэн · салбар, бэлгийн тохиргоо түгжигдсэн.' : 'Салбарын бэлгийн бүрдэл хэсэгт ажилтан, бэлгийн тоог шалгана уу.'}</p>
            <button className="primary" disabled={busy || !!data.settings.huntPrepared} onClick={() => void run(async () => {
                if (!confirm('Салбар тус бүрийн бэлгийн бүрдлийг шалгаад “Бэлгийн эрэл”-ийг бэлтгэх үү?')) return;
                await api('/admin/prepare/hunt', 'POST', {}); await reload();
            })}>{data.settings.huntPrepared ? 'Бэлтгэгдсэн' : 'Энэ тоглоомыг бэлтгэх'}</button>
            <button className="secondary" disabled={busy || !data.settings.huntPrepared} onClick={() => void run(async () => {
                if (!confirm('“Бэлгийн эрэл”-ийн бэлтгэлийг цуцалж, салбар болон бэлгийг засах уу? Бэлэг оноогдсон бол цуцлах боломжгүй.')) return;
                await api('/admin/unprepare/hunt', 'POST', {}); await reload();
            })}>Бэлтгэлийг цуцлах</button>
          </section>
          <section className="panel admin-card">
            <h2>Зураг баталгаажуулах</h2>
            {!pending.length && <p>Шалгах зураг алга.</p>}
            {pending.map((g) => (<Review key={g.id} gift={g} name={people.find((p) => p.id === g.assigned)?.name || ""} refresh={reload}/>))}
          </section>
        </>)}
      {tab === "Ажилтнууд" && (<section className="panel admin-card">
          <div className="card-title">
            <h2>Ажилтан · {people.length}</h2>
            <button className="primary" disabled={registrationLocked || people.length >= 100} onClick={() => setEditing({ type: "employee" })}>
              Ажилтан нэмэх
            </button>
          </div>
          <h3>Ажилтнуудыг CSV-ээр бөөнөөр нэмэх</h3>
          <p>Нийт 100 хүртэл ажилтан. Өмнө бүртгэгдсэн имэйлийг алгасана. Баримтуудыг CSV-д эсвэл дараа нь оруулж болно. CSV-ийн branch багана: ub = УБ, uvurkhangai = Өвөрхангай. Бага насны зургийг «Баримт / Зураг» хэсгээр оруулна.</p>
          <label>CSV файл
            <input type="file" accept=".csv,text/csv" disabled={busy || registrationLocked} onChange={e => {
                const file = e.target.files?.[0];
                if (file) void run(async () => {
                    if (file.size > 200 * 1024) throw new Error('CSV файл 200 KB-аас бага байх ёстой.');
                    setImportCsv(await file.text());
                });
            }}/>
          </label>
          <label>CSV мэдээлэл
            <textarea rows={6} value={importCsv} onChange={e => setImportCsv(e.target.value)} disabled={busy || registrationLocked} placeholder={'name,email,branch,fact1,fact2\nБат,bat@example.com,ub,Баримт нэг,Баримт хоёр'}/>
          </label>
          <button className="primary" disabled={busy || registrationLocked || !importCsv.trim()} onClick={() => void run(async () => {
              const result = await api<{ count: number; credentials: string }>('/admin/employees/import', 'POST', { csv: importCsv });
              setCredentials(result.count ? result.credentials : ''); setImportCsv('');
              setNotice(result.count + ' ажилтны эрх үүсгэлээ.'); await reload();
          })}>CSV импортлох</button>
          {registrationLocked && <p>Оноолт үүссэн тул оролцогч нэмэх, хасах боломжгүй. Нууц үгийг шинэчилж болно.</p>}
          {credentials && <section className="panel">
            <h3>Үүсгэсэн нэвтрэх мэдээлэл</h3>
            <p>Энэ мэдээлэл зөвхөн одоо харагдана. Хадгалж аваад ажилтан бүрт өөрийнх нь эрхийг дамжуулна уу.</p>
            <textarea aria-label="Үүсгэсэн нэвтрэх мэдээлэл" readOnly rows={6} value={credentials}/>
            <button className="secondary" onClick={() => {
                const url = URL.createObjectURL(new Blob(['\uFEFF' + credentials], { type: 'text/csv;charset=utf-8' }));
                const a = document.createElement('a'); a.href = url; a.download = 'private-access.csv'; a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}>CSV татах</button>
            <button className="secondary" onClick={() => setCredentials('')}>Мэдээллийг нуух</button>
          </section>}
          <p>Бэлгийн эрлийг хаасан үед ажилтан бүрийн салбарыг сонгоно. Бэлэг оноогдсон бол салбарыг нь өөрчлөхгүй.</p>
          <div className="simple-list">
            {people.map((p) => (<div key={p.id}>
                <span className="avatar">{p.name[0]}</span>
                <span>
                  <strong>{p.name}</strong>
                  <small>
                    {p.username} · {branchLabel(p.branch)} · {p.facts.length}/2 баримт · {p.photo ? "Зурагтай" : "Зураг оруулаагүй"}
                  </small>
                </span>
                <label className="employee-branch">Салбар
                  <select aria-label={p.name + ' салбар'} value={p.branch} disabled={busy || !!data.settings.huntPrepared || data.access.some(a => a.task === 'hunt' && a.open)} onChange={e => {
                      const selected = e.target.value;
                      if (selected) void run(async () => { await api('/admin/employees/' + p.id + '/branch', 'PATCH', { branch: selected }); await reload(); });
                  }}>{branchOptions}</select>
                </label>
                <button disabled={!!data.settings.mysteryPrepared} onClick={() => setEditing({ type: "facts", id: p.id })}>
                  Баримт / Зураг
                </button>
                <button onClick={() => setEditing({ type: "password", id: p.id })}>Нууц үг</button>
                <button disabled={busy || registrationLocked} onClick={() => void run(async () => {
                    if (!confirm(p.name + ' ажилтны бүртгэлийг устгах уу?')) return;
                    await api('/admin/employees/' + p.id, 'DELETE'); await reload();
                })}>Устгах</button>
              </div>))}
          </div>
        </section>)}
      {tab === "Бэлгүүд" && (<section className="panel admin-card">
          <div className="card-title">
            <h2>Бэлэг · {data.gifts.length}</h2>
            <button className="primary" disabled={!!data.settings.huntPrepared} onClick={() => setEditing({ type: "gift" })}>
              Бэлэг нэмэх
            </button>
          </div>
          {!data.gifts.length && <p>Бэлэг бүрийн салбар, хоёр сэжүүрийг оруулна уу. Хүрд зөвхөн ажилтны өөрийн салбарын бэлгээс онооно.</p>}
          <div className="gift-admin">
            {data.gifts.map((g) => (<div key={g.id}>
                <span>
                  <strong>{g.label} · {branchLabel(g.branch)}</strong>
                  <small>{g.clue}</small>
                  <small>{g.second_clue}</small>
                  <small>
                    {g.assigned ? "Оноогдсон" : "Сул"} · {g.status}
                  </small>
                </span>
                <button disabled={!!g.assigned || !!data.settings.huntPrepared} onClick={() => setEditing({ type: "gift", id: g.id })}>
                  Засах
                </button>
                <button disabled={busy || !!g.assigned || !!data.settings.huntPrepared} onClick={() => void run(async () => {
                    if (!confirm(g.label + ' бэлгийг устгах уу?')) return;
                    await api('/admin/gifts/' + g.id, 'DELETE'); await reload();
                })}>Устгах</button>
              </div>))}
          </div>
          <section className="review-queue">
            <div className="card-title">
              <h2>Ирсэн зургийг админ баталгаажуулах · {pending.length}</h2>
            </div>
            <p>Ажилтан зураг илгээсний дараа оноо автоматаар нэмэгдэхгүй. Админ зургийг харж баталсан үед +100 оноо олгоно. Тохирохгүй бол шалтгаан бичиж дахин зураг авхуулна.</p>
            {!pending.length && <p>Хянах зураг одоогоор ирээгүй байна.</p>}
            {pending.map((g) => <Review key={g.id} gift={g} name={people.find((p) => p.id === g.assigned)?.name || ""} refresh={reload}/>)}
          </section>
        </section>)}
      {tab === "Сорил" && (<section className="panel admin-card">
          <div className="card-title">
            <h2>Сорил · {data.questions.length} асуулт</h2>
            <button className="primary" disabled={data.quiz.stage !== "lobby"} onClick={() => setEditing({ type: "question" })}>
              Асуулт нэмэх
            </button>
          </div>
          {data.quiz.attendance ? <QuizAttendance attendance={data.quiz.attendance}/> : null}
          <p>
            Шинэ жилийн {data.questions.filter((q) => q.category === "newyear").length} ·
            Компанийн {data.questions.filter((q) => q.category === "company").length} · Асуултын тоо, ангиллын харьцааг өөрөө сонгоно.
          </p>
          <div className="question-list">
            {data.questions.map((q, i) => (<div key={q.id}>
                <b>{i + 1}</b>
                <span>
                  <strong>{q.question}</strong>
                  <small>
                    {q.seconds} секунд · {q.points === 'double' ? 'Давхар' : q.points === 'none' ? 'Оноогүй' : 'Энгийн'} · {q.selection === 'multiple' ? 'Олон сонголт' : 'Нэг сонголт'} · Зөв: {(q.correctChoices ?? [q.correct ?? 0]).map(i => q.answers[i]).join(', ')}
                  </small>
                </span>
                <button disabled={data.quiz.stage !== "lobby"} onClick={() => setEditing({ type: "question", id: q.id })}>
                  Засах
                </button>
                <button disabled={busy || data.quiz.stage !== "lobby" || i === 0} onClick={() => void run(async () => {
                    const ids = data.questions.map((q) => q.id);
                    [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
                    await api("/admin/questions/reorder", "PATCH", { ids });
                    await load();
                })}>
                  ↑
                </button>
                <button disabled={busy || data.quiz.stage !== "lobby"} onClick={() => void run(async () => {
                    if (confirm("Асуултыг устгах уу?")) {
                        await api("/admin/questions/" + q.id, "DELETE");
                        await load();
                    }
                })}>
                  Устгах
                </button>
              </div>))}
          </div>
          <button className="primary" onClick={openQuiz}>
            Шууд сорил / Том дэлгэц →
          </button>
          <p>Сорил дууссаны дараа шинэ тойрог үүсгэн дахин тоглож болно. Өмнөх дүн хадгалагдана.</p>
          <form className="question-form" key={data.quiz.roundId + ':' + data.quiz.leaderboardFirst} onSubmit={e => {
              e.preventDefault(); const values = new FormData(e.currentTarget);
              void run(async () => { await api('/admin/quiz/settings', 'PUT', { leaderboardFirst: Number(values.get('leaderboardFirst')) }); await reload(); });
          }}>
            <label>Эхний хэдэн асуултын дараа байр харуулах вэ? (0 = бүгд)
              <input type="number" name="leaderboardFirst" min={0} max={1000} defaultValue={data.quiz.leaderboardFirst} disabled={data.quiz.stage !== 'lobby'} required/>
            </label>
            <button className="secondary" disabled={busy || data.quiz.stage !== 'lobby'}>Сорилын тохиргоо хадгалах</button>
          </form>
          {data.quiz.rounds.length ? <section><h3>Өмнөх тойргууд</h3>{data.quiz.rounds.map((round, i) => <p key={round.id}>Тойрог {data.quiz.rounds.length - i} · {new Date(round.finished).toLocaleString('mn-MN', { timeZone: 'Asia/Ulaanbaatar' })} · {round.maximum} боломжит оноо <button className="secondary" disabled={busy} onClick={() => void run(async () => setArchivedRound(await api('/admin/quiz/rounds/' + round.id)))}>Дүн харах</button></p>)}</section> : null}
          {archivedRound ? <section className="panel"><h3>Өмнөх тойргийн дүн</h3><ol>{archivedRound.standings.map(row => <li key={row.id}>{row.rank}. {row.name} · {row.score} сорилын оноо · {row.grade} / 100</li>)}</ol><button className="secondary" onClick={() => setArchivedRound(null)}>Дүн хаах</button></section> : null}
        </section>)}
      {tab === "Нээлт" && (<section className="panel admin-card">
          <h2>Таск нээх / хаах</h2>
          <p>
            Огноо, гарагаас үл хамааран таск бүрийг тусад нь удирдана. Ажилтнууд зөвхөн нээлттэй
            таскуудыг харна.
          </p>
          <div className="day-controls">
            {tasks.map((t) => {
                const opened = data.access.some((a) => a.task === t.id && a.open);
                return (<div className="day-control" key={t.id}>
                  <div>
                    <strong>{t.label}</strong>
                    <small>{t.detail}</small>
                    <b>{opened ? "НЭЭЛТТЭЙ" : "ХААЛТТАЙ"}</b>
                  </div>
                  <button className={opened ? "secondary" : "primary"} disabled={busy} aria-pressed={opened} onClick={() => void run(async () => {
                        if (t.id === "leaderboard" &&
                            !opened &&
                            !confirm("Нийт онооны самбарыг одоо нээх үү?"))
                            return;
                        await api("/admin/tasks", "PUT", { task: t.id, open: !opened });
                        await reload();
                        setNotice(t.label + (opened ? " хаагдлаа." : " нээгдлээ."));
                    })}>
                    {opened ? "Хаах" : "Нээх"}
                  </button>
                </div>);
            })}
          </div>
          <p>
            Хаахад оноо, илгээсэн мэдээлэл устахгүй.
          </p>
          <section className="panel admin-card">
            <h2>“Энэ хэн бэ?” зөв хариу</h2>
            <p>Тоглогчид хариултаа илгээхэд зөв хариуг харахгүй, зөвхөн эцсийн оноогоо харна. Админ зөв хариуг бүх ажилтанд харуулах эсвэл буцааж нуух боломжтой.</p>
            {!data.settings.mysteryAnswersRevealed ? <button className="primary" disabled={busy || !data.settings.mysteryPrepared} onClick={() => void run(async () => {
                if (!confirm('Зөв хариуг бүх ажилтанд харуулах уу?')) return;
                await api('/admin/mystery/reveal', 'POST', {}); await reload();
                setNotice('“Энэ хэн бэ?” тоглоомын зөв хариу ажилтнуудад нээгдлээ.');
            })}>Зөв хариуг харуулах</button> : <button className="secondary" disabled={busy || !data.settings.mysteryPrepared} onClick={() => void run(async () => {
                if (!confirm('Зөв хариуг бүх ажилтнаас буцааж нуух уу? Эцсийн оноо хэвээр үлдэнэ.')) return;
                await api('/admin/mystery/hide', 'POST', {}); await reload();
                setNotice('“Энэ хэн бэ?” тоглоомын зөв хариуг буцааж нууж, эцсийн оноог хэвээр үлдээлээ.');
            })}>Зөв хариуг буцааж нуух</button>}
            {data.settings.mysteryAnswersRevealed && <div className="mystery-admin-groups">{[...mysteryGroups.entries()].map(([player, answers], groupIndex) => {
                const correctCount = answers.filter(answer => answer.correct === 1).length;
                const answeredCount = answers.filter(answer => answer.chosen).length;
                return <details className="mystery-admin-group" key={player} open={groupIndex === 0}>
                  <summary><strong>{player}</strong><span>{correctCount} / {answers.length} зөв · {answeredCount} / {answers.length} хариулсан</span></summary>
                  <ol>{answers.map(answer => <li key={`${player}-${answer.position}`}><b>{answer.position + 1}-р case:</b> зөв нь <strong>{answer.target}</strong>{answer.chosen ? ` · сонгосон: ${answer.chosen} (${answer.correct ? 'зөв' : 'буруу'})` : ' · хариулаагүй'}</li>)}</ol>
                </details>;
            })}</div>}
          </section>
        </section>)}
      {tab === 'Тохиргоо' && <section className="panel admin-card">
        <h2>Countdown тохиргоо</h2>
        <p>Улаанбаатарын цагаар countdown дуусах огноо, цагийг шууд сонгоно.</p>
        <form className="question-form" key={JSON.stringify(data.settings)} onSubmit={e => {
            e.preventDefault(); const values = Object.fromEntries(new FormData(e.currentTarget));
            void run(async () => {
                await api('/admin/countdown', 'PUT', values); await reload(); setNotice('Countdown тохиргоо хадгалагдлаа.');
            });
        }}>
          <label>Countdown дуусах огноо, цаг
            <input name="countdown_at" type="datetime-local" defaultValue={data.settings.countdown_at}/>
          </label>
          <button className="primary" disabled={busy}>Countdown хадгалах</button>
        </form>
        <form className="question-form" onSubmit={e => {
            e.preventDefault();
            if (!countdownVideo) return;
            void run(async () => {
                await api('/admin/countdown/video', 'POST', countdownVideo);
                setCountdownVideo(null);
                await reload();
                setNotice('Тайлалын бичлэг хадгалагдлаа.');
            });
        }}>
          <label>Тайлалын бичлэг (MP4 эсвэл WebM, 100 MB хүртэл)
            <input type="file" accept="video/mp4,video/webm" onChange={e => setCountdownVideo(e.target.files?.[0] ?? null)}/>
          </label>
          <p>{data.settings.countdownVideoReady ? 'Бичлэг оруулсан.' : 'Бичлэг оруулаагүй.'}</p>
          <button className="secondary" disabled={busy || !countdownVideo}>{busy ? 'Бичлэг оруулж байна…' : 'Бичлэг хадгалах'}</button>
        </form>
      </section>}
    </main>);
}
function Review({ gift, name, refresh, }: {
    gift: Gift;
    name: string;
    refresh: () => Promise<void>;
}) {
    const [note, setNote] = useState("");
    const { busy, error, run } = useAction();
    return (<article className="review-item">
      <img src={`/api/gifts/${gift.id}/photo`} alt={`${name} · ${gift.label}`}/>
      <div>
        <h3>
          {name} · {gift.label}
        </h3>
        <p>{gift.clue}</p>
        {gift.found_location ? <p><strong>Олсон газар:</strong> {gift.found_location}</p> : null}
        <label>
          Дахин зураг хүсэх шалтгаан
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}/>
        </label>
        <div className="button-row">
          <button className="primary" disabled={busy} onClick={() => void run(async () => {
            await api(`/admin/gifts/${gift.id}/review`, "POST", { status: "approved" });
            await refresh();
        })}>
            Батлах · +100
          </button>
          <button className="secondary" disabled={busy || note.trim().length < 5} onClick={() => void run(async () => {
            await api(`/admin/gifts/${gift.id}/review`, "POST", { status: "retry", note });
            await refresh();
        })}>
            Дахин зураг хүсэх
          </button>
        </div>
        <ErrorNote message={error}/>
      </div>
    </article>);
}
function Profile() {
    const { busy, error, run } = useAction();
    const [step, setStep] = useState<1 | 2 | 3>(1);
    const [current, setCurrent] = useState("");
    const [password, setPassword] = useState("");
    const [confirm, setConfirm] = useState("");
    const [validation, setValidation] = useState("");
    const submit = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setValidation("");
        if (step === 1) {
            if (!current)
                return setValidation("Одоогийн нууц үгээ оруулна уу.");
            setStep(2);
            return;
        }
        if (step === 2) {
            if (password.length < 10)
                return setValidation("Шинэ нууц үг дор хаяж 10 тэмдэгтэй байна.");
            if (password !== confirm)
                return setValidation("Шинэ нууц үгүүд таарахгүй байна.");
            void run(async () => {
                await api("/auth/password", "POST", { current, password });
                setCurrent("");
                setPassword("");
                setConfirm("");
                setStep(3);
            });
        }
    };
    return (<main className="page-shell">
      <Header eyebrow="Миний бүртгэл" title="Нууц үг солих" intro="Хэдхэн алхмаар нууц үгээ аюулгүй шинэчилнэ үү."/>
      <form className="panel profile-wizard" onSubmit={submit}>
        <div className="wizard-progress" aria-label="Нууц үг солих алхмууд">
          {[1, 2, 3].map((item) => (<div key={item} className={`wizard-step ${step === item ? "current" : ""} ${step > item ? "complete" : ""}`}>
              <span>{step > item ? "✓" : item}</span>
              <small>{item === 1 ? "Баталгаа" : item === 2 ? "Шинэчлэх" : "Бэлэн"}</small>
            </div>))}
        </div>

        {step === 1 && (<section className="wizard-content">
            <span className="wizard-icon" aria-hidden="true">✦</span>
            <div>
              <p className="eyebrow">1-р алхам</p>
              <h2>Эхлээд таныг баталгаажуулъя</h2>
              <p>Одоо ашиглаж буй нууц үгээ оруулна уу.</p>
            </div>
            <label>
              Одоогийн нууц үг
              <input value={current} onChange={(e) => setCurrent(e.target.value)} type="password" autoComplete="current-password" autoFocus required/>
            </label>
          </section>)}

        {step === 2 && (<section className="wizard-content">
            <span className="wizard-icon" aria-hidden="true">✳</span>
            <div>
              <p className="eyebrow">2-р алхам</p>
              <h2>Шинэ нууц үгээ зохионо уу</h2>
              <p>Дор хаяж 10 тэмдэгтэй, зөвхөн өөрийн мэдэх нууц үг сонгоорой.</p>
            </div>
            <label>
              Шинэ нууц үг
              <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" autoComplete="new-password" autoFocus required minLength={10} maxLength={128}/>
            </label>
            <label>
              Шинэ нууц үгээ давтана уу
              <input value={confirm} onChange={(e) => setConfirm(e.target.value)} type="password" autoComplete="new-password" required minLength={10} maxLength={128}/>
            </label>
          </section>)}

        {step === 3 && (<section className="wizard-content wizard-finished" role="status">
            <span className="wizard-icon">✓</span>
            <div>
              <p className="eyebrow">Амжилттай</p>
              <h2>Нууц үг солигдлоо</h2>
              <p>Дараагийн удаа шинэ нууц үгээрээ нэвтэрнэ үү.</p>
            </div>
          </section>)}

        <ErrorNote message={validation || error}/>
        {step < 3 && (<div className="wizard-actions">
            {step === 2 && (<button type="button" className="secondary" onClick={() => setStep(1)} disabled={busy}>
                Өмнөх
              </button>)}
            <button className="primary" disabled={busy}>
              {step === 1 ? "Үргэлжлүүлэх" : busy ? "Хадгалж байна…" : "Нууц үгээ солих"}
            </button>
          </div>)}
      </form>
    </main>);
}
export default function App() {
    useDepth();
    const [state, setState] = useState<AppState | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState(""), [page, setPage] = useState<Page>("home"), [loggingOut, setLoggingOut] = useState(false), [celebrate, setCelebrate] = useState(false);
    const previous = useRef<AppState | null>(null);
    const refresh = useCallback(async () => {
        try {
            const value = await api<AppState>("/state");
            setState(value);
            setError("");
        }
        catch (e) {
            if (e instanceof ApiError && e.status === 401) {
                setState(null);
                previous.current = null;
            }
            else
                setError(e instanceof Error ? e.message : "Серверт холбогдсонгүй.");
        }
        finally {
            setLoading(false);
        }
    }, []);
    useEffect(() => {
        void refresh();
    }, [refresh]);
    useEffect(() => {
        if (!state)
            return;
        const id = setInterval(() => void refresh(), 10000);
        return () => clearInterval(id);
    }, [!!state, refresh, page]);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const old = previous.current;
        if (state &&
            old &&
            old.me.id === state.me.id &&
            (state.scores.gift > old.scores.gift ||
                (!old.released && state.released))) {
            setCelebrate(true);
            timer = setTimeout(() => setCelebrate(false), 1800);
        }
        previous.current = state;
        return () => {
            if (timer)
                clearTimeout(timer);
        };
    }, [state]);
    const navigate = (p: Page) => {
        setPage(p);
        window.scrollTo({ top: 0, behavior: "smooth" });
    };
    const admin = state?.me.role === "admin";
    let content: ReactNode;
    if (loading)
        content = <Empty>Ачаалж байна…</Empty>;
    else if (!state)
        content = <Login onLogin={refresh}/>;
    else if (page === "admin" && admin)
        content = <Admin refreshApp={refresh} openQuiz={() => navigate("quiz")}/>;
    else if (page === "profile")
        content = <Profile />;
    else if (page === "home")
        content = <Home state={state} navigate={navigate}/>;
    else if (!visiblePage(state, page))
        content = <Empty>Энэ таск хаалттай байна.</Empty>;
    else if (page === "leaderboard")
        content = <Leaderboard state={state}/>;
    else if (page === "quiz")
        content = <QuizGame isAdmin={!!admin}/>;
    else if (page === "mystery" && !state.settings.mysteryPrepared)
        content = <Empty>Зохион байгуулагч “Энэ хэн бэ?” тоглоомыг бэлдэж байна.</Empty>;
    else if (page === "hunt" && !state.settings.huntPrepared)
        content = <Empty>Зохион байгуулагч тоглоомыг бэлдэж байна.</Empty>;
    else if (page === "mystery")
        content = <Mystery state={state} refresh={refresh}/>;
    else if (page === "hunt")
        content = <Hunt state={state} refresh={refresh}/>;
    else
        content = <Empty>Энэ даалгавар байхгүй байна.</Empty>;
    return (<div className="app">
      <Snowfall />
      <Celebration active={celebrate}/>
      {state && (<header className="topbar">
          <Brand />
          <nav>
            {nav
                .filter((n) => visiblePage(state, n.id))
                .map((n) => (<button key={n.id} className={n.id === page ? "active" : ""} onClick={() => navigate(n.id)}>
                  {n.label}
                </button>))}
          </nav>
          <div className="header-actions">
            <button className="profile" aria-label="Миний бүртгэл" onClick={() => navigate("profile")}>
              {state.me.name.slice(0, 2)}
            </button>
            <button type="button" className="logout-button" disabled={loggingOut} onClick={async () => {
                if (loggingOut)
                    return;
                setLoggingOut(true);
                try {
                    await api("/auth/logout", "POST", {});
                    setState(null);
                    previous.current = null;
                    navigate("home");
                }
                catch (e) {
                    setError(e instanceof Error ? e.message : "Гарах үед алдаа гарлаа.");
                }
                finally {
                    setLoggingOut(false);
                }
            }}>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 5H5v14h4M14 8l4 4-4 4M9 12h9"/>
              </svg>
              {loggingOut ? "Гарч байна…" : "Гарах"}
            </button>
          </div>
        </header>)}
      <ErrorNote message={error}/>
      {content}
      {state && (<nav className="mobile-nav">
          {nav
                .filter((n) => visiblePage(state, n.id))
                .map((n) => (<button key={n.id} className={n.id === page ? "active" : ""} onClick={() => navigate(n.id)}>
                <span>{n.icon}</span>
                <small>{n.label}</small>
              </button>))}
        </nav>)}
      <footer>
        <Brand />
        <p>Ид шидийг хамтдаа бүтээе.</p>
      </footer>
    </div>);
}
