import { randomBytes, randomUUID } from 'node:crypto';

export class AccountError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}
export const MAX_EMPLOYEES = 100;
export function assertRegistrationOpen(store, additional = 1) {
    const readiness = store.one('SELECT mystery_prepared,hunt_prepared FROM settings WHERE id=1');
    if (readiness.mystery_prepared || readiness.hunt_prepared)
        throw new AccountError('Тоглоом бэлтгэсний дараа ажилтан нэмж болохгүй.', 409);
    if (store.one('SELECT COUNT(*) n FROM partners').n)
        throw new AccountError('Захианы оноолт үүссэн тул ажилтан нэмж болохгүй.', 409);
    if (store.one("SELECT COUNT(*) n FROM users WHERE role='employee'").n + additional > MAX_EMPLOYEES)
        throw new AccountError(`Нийт ажилтан ${MAX_EMPLOYEES}-аас их болохгүй.`);
}
export function parseCsv(input) {
    const rows = [];
    let row = [], cell = '', quoted = false, closed = false;
    for (let i = 0; i < input.length; i++) {
        const c = input[i];
        if (quoted) {
            if (c === '"' && input[i + 1] === '"') { cell += '"'; i++; }
            else if (c === '"') { quoted = false; closed = true; }
            else cell += c;
        } else if (c === ',' || c === '\n' || c === '\r') {
            row.push(cell); cell = ''; closed = false;
            if (c !== ',') {
                if (c === '\r' && input[i + 1] === '\n') i++;
                if (row.some(v => v.trim())) rows.push(row);
                row = [];
            }
        } else if (c === '"') {
            if (cell || closed) throw new AccountError('CSV ишлэл буруу.');
            quoted = true;
        } else {
            if (closed) {
                if (c === ' ' || c === '\t') continue;
                throw new AccountError('CSV ишлэлийн дараах утга буруу.');
            }
            cell += c;
        }
    }
    if (quoted) throw new AccountError('CSV ишлэл хаагдаагүй.');
    row.push(cell);
    if (row.some(v => v.trim())) rows.push(row);
    return rows;
}
export async function prepareImport(input, store, hashPassword) {
    if (typeof input !== 'string') throw new AccountError('CSV мэдээлэл оруулна уу.');
    const [rawHeaders, ...rows] = parseCsv(input.replace(/^\uFEFF/, ''));
    const headers = rawHeaders?.map(h => h.trim());
    if (!headers || !['name', 'email'].every(h => headers.includes(h)) || new Set(headers).size !== headers.length)
        throw new AccountError('CSV толгой: name,email,branch,fact1,fact2');
    if (!rows.length || rows.length > MAX_EMPLOYEES) throw new AccountError('CSV-д 1–100 ажилтан оруулна уу.');
    assertRegistrationOpen(store, 0);
    const seen = new Set(), records = [];
    for (const cells of rows) {
        if (cells.length !== headers.length) throw new AccountError('CSV баганын тоо толгойтой таарахгүй байна.');
        const r = Object.fromEntries(headers.map((h, i) => [h, cells[i].trim()]));
        const username = r.email.toLowerCase(), department = r.department || '—';
        if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(username) || username.length > 80 || r.name.length < 2 || r.name.length > 100 || department.length > 100)
            throw new AccountError('Нэр / имэйл / хэлтсийн утга эсвэл урт буруу: ' + r.name);
        if (seen.has(username)) throw new AccountError('Давхардсан имэйл: ' + username);
        seen.add(username);
        const branch = r.branch || '';
        if (!['', 'ub', 'uvurkhangai'].includes(branch)) throw new AccountError('branch багана ub эсвэл uvurkhangai байна.');
        const facts = [r.fact1 || '', r.fact2 || ''];
        if (facts.some(Boolean) && facts.some(f => f.length < 5 || f.length > 300))
            throw new AccountError('Хоёр баримтыг тус бүр 5–300 тэмдэгтээр бөглөнө үү.');
        if (store.one('SELECT id FROM users WHERE username=?', username)) continue;
        records.push({ id: randomUUID(), username, name: r.name, department, branch, password: randomBytes(12).toString('base64url'), facts: JSON.stringify(facts.some(Boolean) ? facts : []) });
    }
    assertRegistrationOpen(store, records.length);
    for (const r of records) r.hash = await hashPassword(r.password);
    return records;
}
export function insertImport(store, records, beforeInsert = () => {}) {
    store.transaction(() => {
        assertRegistrationOpen(store, records.length);
        if (records.some(r => store.one('SELECT id FROM users WHERE username=?', r.username)))
            throw new AccountError('Нэвтрэх нэр давхардсан. Жагсаалтаа шинэчлээд дахин импортлоно уу.', 409);
        beforeInsert();
        for (const r of records) store.run("INSERT INTO users(id,username,name,department,branch,role,password,facts) VALUES(?,?,?,?,?,'employee',?,?)", r.id, r.username, r.name, r.department, r.branch, r.hash, r.facts);
    });
}
export function accessCsv(records) {
    const quote = v => '"' + String(v).replaceAll('"', '""') + '"';
    return 'name,email,department,password\n' + records.map(r => [r.name, r.username, r.department, r.password].map(quote).join(',')).join('\n') + '\n';
}
