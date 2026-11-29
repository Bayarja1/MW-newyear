import { useRef, useState, type FormEvent } from 'react';
import type { AdminData } from '../api';

type Values = { name: string; facts: string[]; imageData?: string; };
export function EmployeeFactsEditor({ employee, onSave }: { employee: AdminData['employees'][number]; onSave: (values: Values) => Promise<void> }) {
    const [image, setImage] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [reading, setReading] = useState(false);
    const [error, setError] = useState('');
    const sequence = useRef(0);
    async function save(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (busy || reading) return;
        const fields = new FormData(e.currentTarget);
        if (!image && !employee.photo) { setError('Бага насны зургийг оруулна уу.'); return; }
        setBusy(true); setError('');
        try { await onSave({ name: String(fields.get('name')), facts: [0, 1].map(i => String(fields.get('fact' + i))), ...(image ? { imageData: image } : {}) }); }
        catch (e) { setError(e instanceof Error ? e.message : 'Хадгалж чадсангүй.'); }
        finally { setBusy(false); }
    }
    const preview = image || employee.photo;
    return <form className="question-form" onSubmit={save}>
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <label>Нэр<input name="name" defaultValue={employee.name} required minLength={2} maxLength={100}/></label>
            {[0, 1].map(i => <label key={i}>Баримт {i + 1}<textarea name={'fact' + i} defaultValue={employee.facts[i] || ''} required minLength={5} maxLength={300}/></label>)}
            <label>Бага насны зураг
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => {
                    const file = e.target.files?.[0];
                    const version = ++sequence.current;
                    setReading(false); setError('');
                    if (!file) return;
                    if (file.size > 5 * 1024 * 1024) { setError('Зураг 5 MB-аас бага байх ёстой.'); e.target.value = ''; return; }
                    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { setError('JPG, PNG эсвэл WebP зураг сонгоно уу.'); e.target.value = ''; return; }
                    setReading(true);
                    const reader = new FileReader();
                    reader.onload = () => { if (version === sequence.current) { setImage(String(reader.result)); setReading(false); } };
                    reader.onerror = () => { if (version === sequence.current) { setError('Зургийг уншиж чадсангүй.'); setReading(false); } };
                    reader.readAsDataURL(file);
                }}/>
            </label>
            <p>Энэ зураг болон 2 баримтаар бусад ажилтан «Энэ хэн бэ?» даалгаварт таныг таана. JPG, PNG, WebP · 5 MB хүртэл.</p>
            {preview && <img className="childhood-photo" src={preview} alt="Бага насны зургийн урьдчилсан харагдац"/>}
            {error && <p role="alert" className="error">{error}</p>}
            <button className="primary" disabled={busy || reading} type="submit">{busy ? 'Хадгалж байна…' : 'Хадгалах'}</button>
        </fieldset>
    </form>;
}
