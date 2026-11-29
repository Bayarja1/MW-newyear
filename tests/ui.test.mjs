// Component UI -> real HTTP API -> disposable SQLite -> rendered result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import sharp from 'sharp';
import { JSDOM } from 'jsdom';
import { createServer as createViteServer } from 'vite';
import { createApp, hashPassword } from '../server/app.mjs';
import { parseCsv } from '../server/people.mjs';

test('UI: administrator configures the event and all employee tasks reach the database and screen', { timeout: 120000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'dogdlol-ui-test-'));
    const app = createApp({ dataDir: dir });
    const { run, one } = app.store;
    const password = 'ui-test-password-2026', hash = await hashPassword(password);
    run("INSERT INTO users(id,username,name,role,password) VALUES('admin','organizer','Test Admin','admin',?)", hash);
    for (let i = 0; i < 7; i++) {
        run("INSERT INTO users(id,username,name,department,role,password,facts) VALUES(?,?,?,'Team','employee',?,?)", 'u' + i, 'person' + i, 'Person ' + i, hash, JSON.stringify(['First fact ' + i, 'Second fact ' + i]));
        run('INSERT INTO gifts(id,label,clue,second_clue) VALUES(?,?,?,?)', 'g' + i, 'Gift ' + i, 'First gift clue', 'Second gift clue');
    }
    const childhood = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'green' } }).png().toBuffer();
    run("UPDATE users SET childhood_photo=? WHERE role='employee'", childhood);
    for (let i = 0; i < 9; i++) run('INSERT INTO questions(id,question,answers,correct,explanation,category,seconds,position) VALUES(?,?,?,?,?,?,?,?)', 'q' + i, 'Question ' + i, JSON.stringify(['One','Two','Three','Four']), 0, 'Explanation', i < 4 ? 'newyear' : 'company', 120, i);
    await new Promise(r => app.server.listen(0, '127.0.0.1', r));
    run("UPDATE users SET branch='ub' WHERE role='employee'");
    run("UPDATE gifts SET branch='ub'");
    const base = 'http://127.0.0.1:' + app.server.address().port;
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: base });
    const originalFetch = globalThis.fetch;
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const globals = ['window', 'document', 'HTMLElement', 'Node', 'MutationObserver', 'FormData', 'FileReader', 'getComputedStyle', 'confirm', 'IS_REACT_ACT_ENVIRONMENT'];
    const previous = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const key of ['window', 'document', 'HTMLElement', 'Node', 'MutationObserver', 'FormData', 'FileReader']) globalThis[key] = key === 'window' ? dom.window : dom.window[key];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    globalThis.confirm = () => true;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    dom.window.matchMedia = () => ({ matches: false }); dom.window.scrollTo = () => {};
    let cookie = '';
    globalThis.fetch = async (path, options = {}) => {
        const response = await originalFetch(new URL(path, base), { ...options, headers: { ...options.headers, cookie } });
        if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
        return response;
    };
    let vite, cleanup;
    t.after(async () => {
        await React.act(async () => cleanup?.());
        await vite?.close();
        await new Promise(r => { app.server.close(r); app.server.closeAllConnections(); });
        app.store.db.close(); dom.window.close(); globalThis.fetch = originalFetch;
        Object.defineProperty(globalThis, 'navigator', originalNavigator);
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
        }
        rmSync(dir, { recursive: true, force: true });
    });
    const library = await import('@testing-library/react');
    library.configure({ asyncUtilTimeout: 10000, getElementError: message => new Error(message + '\nRendered text: ' + document.body.textContent?.slice(-3000)) });
    const { render, fireEvent, screen, waitFor, within, act } = library; cleanup = library.cleanup;
    vite = await createViteServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
    const { default: App } = await vite.ssrLoadModule('/src/App.tsx');
    render(React.createElement(App));
    const button = name => screen.getByRole('button', { name, exact: true });
    async function press(name) {
        await waitFor(() => assert.equal(button(name).disabled, false));
        fireEvent.click(button(name));
    }
    const nav = name => within(document.querySelector('.topbar nav')).getByRole('button', { name, exact: true });
    const change = (name, value) => fireEvent.change(screen.getByLabelText(name, { exact: true }), { target: { value } });
    async function login(username, secret) {
        await screen.findByLabelText('Нэвтрэх нэр'); change('Нэвтрэх нэр', username); change('Нууц үг', secret);
        await press('Нэвтрэх →'); await screen.findByRole('button', { name: 'Гарах' });
    }
    async function external(path, data, as) {
        if (path === '/admin/quiz/control') {
            const q = one('SELECT round_id,version FROM quiz WHERE id=1'); data = { roundId: q.round_id, version: q.version, ...data };
        }
        const r = await originalFetch(base + '/api' + path, { method: 'POST', headers: { cookie: as || '', 'X-Requested-With': 'Dogdlol', 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
        assert.ok(r.ok, await r.clone().text()); return r;
    }
    await login('organizer', password);
    fireEvent.click(nav('Удирдлага')); await screen.findByText('Баярын удирдлага');
    fireEvent.click(await screen.findByRole('button', { name: 'Тохиргоо', exact: true }));
    change('Эхлэх огноо (даваа гараг)', '2026-12-14'); change('Эхлэх цаг', '10:30'); change('Баасан гарагийн тайлал хийх цаг', '17:00');
    await press('Тохиргоо хадгалах');
    await waitFor(() => assert.equal(one('SELECT opening_time FROM settings').opening_time, '10:30'));
    await screen.findByText('Тохиргоо хадгалагдлаа.');

    await press('Ажилтнууд');
    fireEvent.change(screen.getByLabelText('Person 0 салбар'), { target: { value: 'uvurkhangai' } });
    await waitFor(() => assert.equal(one("SELECT branch FROM users WHERE id='u0'").branch, 'uvurkhangai'));
    await waitFor(() => assert.equal(screen.getByLabelText('Person 0 салбар').disabled, false));
    fireEvent.change(screen.getByLabelText('Person 0 салбар'), { target: { value: 'ub' } });
    await waitFor(() => assert.equal(one("SELECT branch FROM users WHERE id='u0'").branch, 'ub'));

    change('CSV мэдээлэл', 'name,email,department,branch,fact1,fact2\nNew UI Person,new@example.com,New Team,ub,First valid fact,Second valid fact\n');
    await press('CSV импортлох');
    const access = await screen.findByLabelText('Үүсгэсэн нэвтрэх мэдээлэл');
    const [, [, username, , generatedPassword]] = parseCsv(access.value);
    const employee = one('SELECT id FROM users WHERE username=?', username);
    assert.ok(employee); assert.equal(one('SELECT COUNT(*) n FROM users').n, 9);
    const employeeRow = (await screen.findByText('New UI Person', { selector: 'strong' })).closest('.simple-list > div');
    fireEvent.click(within(employeeRow).getByRole('button', { name: 'Баримт / Зураг' }));
    assert.equal(screen.queryByLabelText('Хэлтэс'), null);
    assert.equal(screen.queryByLabelText('Баримт 3'), null);
    fireEvent.change(screen.getByLabelText('Бага насны зураг'), { target: { files: [new dom.window.File([childhood], 'childhood.png', { type: 'image/png' })] } });
    await waitFor(() => assert.equal(button('Хадгалах').disabled, false));
    await press('Хадгалах');
    await waitFor(() => assert.ok(one('SELECT childhood_photo FROM users WHERE id=?', employee.id).childhood_photo));
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Хадгалах', exact: true }), null));
    await press('Бэлгүүд'); await press('Бэлэг нэмэх');
    change('Салбар', 'ub');
    change('Бэлгийн дугаар / нэр', 'New UI Gift'); change('Эхний сэжүүр', 'First new UI clue'); change('Хоёр дахь сэжүүр', 'Second new UI clue');
    await waitFor(() => assert.equal(button('Хадгалах').disabled, false));
    await press('Хадгалах');
    await waitFor(() => assert.equal(one('SELECT COUNT(*) n FROM gifts').n, 8));
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Хадгалах', exact: true }), null));
    fireEvent.click(within(document.querySelector('.admin-tabs')).getByRole('button', { name: 'Сорил', exact: true })); await press('Асуулт нэмэх');
    change('Асуулт', 'New UI question');
    for (let i = 1; i <= 4; i++) change('Сонголт ' + i, 'Answer ' + i);
    change('Хугацаа (секунд)', '120');
    await waitFor(() => assert.equal(button('Хадгалах').disabled, false));
    await press('Хадгалах');
    await waitFor(() => assert.equal(one('SELECT COUNT(*) n FROM questions').n, 10));
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Хадгалах', exact: true }), null));
    const firstQuestion = screen.getByText('Question 0', { selector: 'strong', exact: true }).closest('.question-list > div');
    fireEvent.click(within(firstQuestion).getByRole('button', { name: 'Засах' }));
    change('Хариулах горим', 'multiple'); change('Онооны горим', 'double');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Сонголт 3 зөв', exact: true }));
    const questionImage = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer();
    fireEvent.change(screen.getByLabelText(/Асуултын зураг/), { target: { files: [new dom.window.File([questionImage], 'question.png', { type: 'image/png' })] } });
    await press('Хадгалах');
    await waitFor(() => assert.equal(one("SELECT points FROM questions WHERE id='q0'").points, 'double'));
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Хадгалах', exact: true }), null));
    await press('Тойм'); await press('Оноолтыг үүсгэж бэлдэх');
    await screen.findByRole('button', { name: 'Тоглоом бэлтгэгдсэн', exact: true });
    await press('Нээлт');
    assert.equal(screen.queryByText('Нууц захиа'), null);
    for (const name of ['Энэ хэн бэ?', 'Бэлгийн эрэл', 'Шинэ жилийн сорил', 'Ид шидийн тайлал']) {
        const card = screen.getByText(name, { selector: 'strong', exact: true }).closest('.day-control');
        await waitFor(() => assert.equal(within(card).getByRole('button').disabled, false));
        fireEvent.click(within(card).getByRole('button', { name: 'Нээх', exact: true }));
        await waitFor(() => assert.equal(within(card).getByRole('button', { name: 'Хаах', exact: true }).disabled, false));
    }

    // Admin remains on the overview while another employee sends a proof photo.
    await press('Тойм');
    const employeeLogin = await external('/auth/login', { username: 'person0', password });
    const otherCookie = employeeLogin.headers.get('set-cookie').split(';')[0];
    const { id: otherGift } = await (await external('/gifts/spin', {}, otherCookie)).json();
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
    const uploaded = await originalFetch(base + '/api/gifts/' + otherGift + '/photo', { method: 'POST', headers: { cookie: otherCookie, 'X-Requested-With': 'Dogdlol' }, body: png });
    assert.equal(uploaded.status, 200);
    await screen.findByRole('button', { name: 'Батлах · +100' }, { timeout: 7000 });
    await press('Батлах · +100');
    await waitFor(() => assert.equal(one('SELECT status FROM gifts WHERE id=?', otherGift).status, 'approved'));
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Батлах · +100' }), null));
    await press('Гарах'); await login(username, generatedPassword);

    fireEvent.click(nav('Энэ хэн бэ?'));
    for (const q of app.store.all('SELECT m.*,u.name FROM mystery m JOIN users u ON u.id=m.target WHERE m.player=? ORDER BY m.position', employee.id)) {
        assert.ok((await screen.findByAltText('Бага насны зураг')).getAttribute('src').startsWith('/api/mystery/'));
        const target = screen.getByText(q.name, { selector: 'strong', exact: true }).closest('button');
        await waitFor(() => assert.equal(target.disabled, false)); fireEvent.click(target);
        await press('Хариултаа илгээх');
        await screen.findByText('Зөв хариуллаа! +20 оноо'); await press('Дараагийн асуулт →');
        if (q.position < 4) await screen.findByText('Асуулт ' + (q.position + 2) + ' / 5');
    }
    await screen.findByText('Бүх 5 асуултаа дуусгалаа!'); assert.equal(app.score(employee.id).mystery, 100);
    assert.equal(screen.queryByRole('button', { name: 'Нууц захиа', exact: true }), null);
    fireEvent.click(nav('Бэлгийн эрэл')); await press('Хүрдийг эргүүлэх');
    await screen.findByRole('button', { name: 'Эрх ашиглагдсан' }, { timeout: 5000 });
    const file = new File([png], 'proof.png', { type: 'image/png' });
    fireEvent.change(document.querySelector('input[type=file]'), { target: { files: [file] } });
    await press('Зургаа илгээх');
    await screen.findByText('Зургийг шалгаж байна. Баталсны дараа 100 оноо нэмэгдэнэ.');
    const gift = one('SELECT id FROM gifts WHERE assigned=?', employee.id).id;
    fireEvent.click(nav('Оноо')); await screen.findAllByText('100 / 300');
    const adminLogin = await external('/auth/login', { username: 'organizer', password });
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
    await act(async () => { await external('/admin/gifts/' + gift + '/review', { status: 'approved' }, adminCookie); });
    await screen.findByText('200 / 300', {}, { timeout: 7000 });

    fireEvent.click(nav('Сорил'));
    await screen.findByRole('button', { name: 'Сорилд нэгдэх' }); await press('Сорилд нэгдэх');
    await act(async () => { await external('/admin/quiz/control', { action: 'start' }, adminCookie); });
    await screen.findByText('Бэлдээрэй!');
    await screen.findByAltText('Асуултын зураг');
    await waitFor(() => assert.equal(screen.getByRole('button', { name: 'А One' }).disabled, false), { timeout: 6000 });
    fireEvent.click(screen.getByRole('button', { name: 'А One' }));
    assert.equal(one('SELECT COUNT(*) n FROM quiz_answers WHERE user_id=?', employee.id).n, 0);
    fireEvent.click(screen.getByRole('button', { name: 'В Three' }));
    await press('Хариу илгээх');
    await waitFor(() => assert.equal(app.score(employee.id).quiz, 18));
    const rawScore = one('SELECT points FROM quiz_answers WHERE user_id=?', employee.id).points;
    assert.ok(rawScore > 1900 && rawScore <= 2000);
    await act(async () => { await external('/admin/quiz/control', { action: 'reveal' }, adminCookie); });
    await screen.findByText('Зөв хариулт: One, Three', {}, { timeout: 3000 });
    await screen.findByText(`Зөв хариуллаа! +${rawScore} оноо`);
    await act(async () => { await external('/admin/quiz/control', { action: 'next' }, adminCookie); });
    await screen.findByText('Хэн тэргүүлж байна?', {}, { timeout: 3000 });
    await act(async () => { await external('/admin/quiz/control', { action: 'finish' }, adminCookie); });
    await screen.findByText('Сорил дууслаа!', {}, { timeout: 3000 });
    await screen.findByText('Баярын хамгийн сайн оноо: 18 / 100');
    await screen.findByText('Манай шилдгүүд!');
    assert.equal(Object.values(app.score(employee.id)).reduce((a, b) => a + b, 0), 318);
    await press('Гарах'); await login('organizer', password);
    fireEvent.click(nav('Сорил'));
    await screen.findByRole('button', { name: 'Шинэ тойрог · Дахин тоглох' });
    await press('Шинэ тойрог · Дахин тоглох');
    await screen.findByText('Бүгд бэлэн үү?');
    assert.equal(one('SELECT COUNT(*) n FROM quiz_rounds').n, 1);
    assert.equal(one('SELECT COUNT(*) n FROM quiz_players').n, 0);
    assert.equal(app.score(employee.id).quiz, 18);
});
