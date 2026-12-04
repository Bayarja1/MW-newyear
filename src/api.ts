export type TaskKey = "mystery" | "hunt" | "quiz" | "leaderboard";
export type TaskAccess = {
    task: TaskKey;
    open: boolean;
};
export class ApiError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}
export async function api<T = unknown>(path: string, method = "GET", data?: unknown): Promise<T> {
    const upload = data instanceof File;
    const response = await fetch("/api" + path, {
        method,
        credentials: "same-origin",
        headers: method === "GET"
            ? {}
            : {
                "X-Requested-With": "Dogdlol",
                "Content-Type": upload ? (data as File).type : "application/json",
            },
        body: data === undefined ? undefined : upload ? (data as File) : JSON.stringify(data),
    });
    const text = await response.text();
    let body: { error?: string } = {};
    try {
        body = text ? JSON.parse(text) : {};
    }
    catch {
        // Reverse proxies can return an HTML error page before the request reaches the API.
    }
    if (!response.ok) {
        const proxyMessage = response.status === 413
            ? "Бичлэг серверийн upload хязгаараас хэтэрлээ."
            : response.status >= 500
                ? "Сервер хүсэлтийг гүйцэтгэж чадсангүй."
                : "Хүсэлт амжилтгүй.";
        throw new ApiError(response.status, body.error || proxyMessage);
    }
    return body as T;
}
export type Person = {
    id: string;
    name: string;
    department: string;
    branch: string;
};
export type Question = {
    id: string;
    question: string;
    answers: string[];
    correct?: number;
    correctChoices?: number[];
    selection: 'single' | 'multiple';
    points: 'standard' | 'double' | 'none';
    image?: string | null;
    explanation?: string;
    category: string;
    seconds: number;
    position?: number;
};
export type Scores = {
    mystery: number;
    gift: number;
    quiz: number;
};
export type Gift = {
    branch: string;
    id: string;
    label: string;
    clue: string;
    second_clue: string;
    found_location?: string;
    status: string;
    note: string;
    assigned?: string | null;
    hasPhoto?: boolean;
    photo?: string | null;
};
export type Settings = {
    start_date: string;
    opening_time: string;
    friday_time: string;
    countdown_at: string;
    countdownVideoReady: boolean;
    prepared: boolean;
    mysteryPrepared?: boolean;
    mysteryAnswersRevealed?: boolean;
    huntPrepared?: boolean;
    released?: boolean;
};
export type AppState = {
    me: Person & {
        username: string;
        role: "admin" | "employee";
    };
    settings: Settings;
    stage: number;
    access: TaskAccess[];
    released: boolean;
    scores: Scores;
    mysteryResult?: { correct: number; total: number } | null;
    employees: Person[];
    giftProgress: { approved: number; total: number };
    gift: Gift | null;
    mystery: {
        id: string;
        position: number;
        chosen: string | null;
        correct: number | null;
        targetName?: string | null;
        facts: string[];
        photo: string | null;
    }[];

};
export type LiveQuiz = {
    open: boolean;
    roundId: string;
    version: number;
    stage: 'lobby' | 'ready' | 'question' | 'reveal' | 'leaderboard' | 'final';
    position: number;
    total: number;
    deadline: number;
    serverNow: number;
    question: Question | null;
    readyUntil: number;
    choices: number[] | null;
    hasJoined: boolean;
    online: number;
    players: number;
    attendance: { total: number; joined: { id: string; name: string }[]; missing: { id: string; name: string }[] } | null;
    answered: number;
    score: number;
    maximum: number;
    eventScore: number;
    result: { correct: boolean; points: number } | null;
    counts: number[] | null;
    standings: QuizStanding[];
    leaderboardFirst: number;
    showLeaderboard: boolean;
    rounds: { id: string; started: number; finished: number; maximum: number }[];
};
export type QuizStanding = { id: string; name: string; department: string; score: number; rank: number; grade: number };
export type AdminData = {
    registrationLocked: boolean;
    access: TaskAccess[];
    settings: Settings;
    mysteryAnswers: { player: string; target: string; position: number; correct: number | null; chosen: string | null }[];
    employees: (Person & {
        username: string;
        role: string;
        active: number;
        facts: string[];
        photo: string | null;
    })[];
    gifts: Gift[];
    questions: Question[];
    quiz: LiveQuiz;
};
