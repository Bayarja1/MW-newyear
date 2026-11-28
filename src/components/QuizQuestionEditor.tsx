import { useState, type FormEvent } from 'react';
import type { Question } from '../api';

export function QuizQuestionEditor({ question, busy, onSave }: {
    question?: Question;
    busy: boolean;
    onSave: (data: Record<string, unknown>) => Promise<void>;
}) {
    const [answers, setAnswers] = useState(question?.answers ?? ['', '', '', '']);
    const [correct, setCorrect] = useState(question?.correctChoices ?? (question ? [question.correct ?? 0] : [0]));
    const [selection, setSelection] = useState<'single' | 'multiple'>(question?.selection ?? 'single');
    const [file, setFile] = useState<File | null>(null);
    const [removeImage, setRemoveImage] = useState(false);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const disabled = busy || saving;
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (disabled) return;
        const form = Object.fromEntries(new FormData(e.currentTarget));
        setSaving(true); setError('');
        try {
            if (!correct.length) throw new Error('Зөв хариулт сонгоно уу.');
            let imageData: string | undefined;
            if (file) {
                if (file.size > 5 * 1024 * 1024) throw new Error('Зураг 5 MB хүртэл байна.');
                imageData = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result));
                    reader.onerror = () => reject(new Error('Зураг уншигдсангүй.'));
                    reader.readAsDataURL(file);
                });
            }
            await onSave({ ...form, answers, correctChoices: correct, selection, seconds: Number(form.seconds), imageData, removeImage });
        } catch (e) { setError(e instanceof Error ? e.message : 'Хадгалж чадсангүй.'); }
        finally { setSaving(false); }
    }
    return <form className="question-form" onSubmit={e => void submit(e)}>
        <label>Асуулт<textarea name="question" defaultValue={question?.question} required minLength={5} maxLength={500} disabled={disabled}/></label>
        <label>Ангилал<select name="category" defaultValue={question?.category ?? 'general'} disabled={disabled}>
            <option value="general">Ерөнхий</option><option value="newyear">Шинэ жилийн мэдлэг</option><option value="company">Компанийн дурсамж</option>
        </select></label>
        <label>Хариулах горим<select value={selection} disabled={disabled} onChange={e => {
            const next = e.target.value as 'single' | 'multiple'; setSelection(next);
            if (next === 'single') setCorrect([correct[0] ?? 0]);
        }}><option value="single">Нэг зөв хариулт</option><option value="multiple">Олон зөв хариулт</option></select></label>
        <fieldset disabled={disabled}><legend>Хариултууд ба зөв сонголт</legend>
            {answers.map((answer, i) => <div className="quiz-option-edit" key={i}>
                <label>Сонголт {i + 1}<input value={answer} required maxLength={200} onChange={e => setAnswers(answers.map((a, index) => index === i ? e.target.value : a))}/></label>
                <label className="quiz-correct-toggle"><input type={selection === 'single' ? 'radio' : 'checkbox'} name="correctChoice" checked={correct.includes(i)} onChange={() => setCorrect(selection === 'single' ? [i] : correct.includes(i) ? correct.filter(c => c !== i) : [...correct, i])}/>Сонголт {i + 1} зөв</label>
                <button type="button" disabled={answers.length <= 2} aria-label={`Сонголт ${i + 1} устгах`} onClick={() => {
                    setAnswers(answers.filter((_, index) => index !== i));
                    setCorrect(correct.filter(c => c !== i).map(c => c > i ? c - 1 : c));
                }}>Устгах</button>
            </div>)}
            <button type="button" className="secondary" disabled={answers.length >= 8} onClick={() => setAnswers([...answers, ''])}>Сонголт нэмэх</button>
        </fieldset>
        <div className="option-grid">
            <label>Онооны горим<select name="points" defaultValue={question?.points ?? 'standard'} disabled={disabled}>
                <option value="standard">Энгийн · 500–1000</option><option value="double">Давхар · 1000–2000</option><option value="none">Оноогүй · 0</option>
            </select></label>
            <label>Хугацаа (секунд)<input name="seconds" type="number" min={5} max={240} defaultValue={question?.seconds ?? 20} required disabled={disabled}/></label>
        </div>
        {question?.image && !removeImage && !file ? <div><img className="quiz-question-image" src={question.image} alt="Одоогийн асуултын зураг"/><button type="button" className="secondary" disabled={disabled} onClick={() => setRemoveImage(true)}>Зураг хасах</button></div> : null}
        <label>Асуултын зураг<input type="file" accept="image/jpeg,image/png,image/webp" disabled={disabled} onChange={e => setFile(e.target.files?.[0] ?? null)}/><small>JPG, PNG, WebP · 5 MB хүртэл</small></label>
        {file ? <p>{file.name}<button type="button" disabled={disabled} onClick={() => setFile(null)}>Сонгосон зургийг болих</button></p> : null}
        <label>Тайлбар<textarea name="explanation" defaultValue={question?.explanation} maxLength={1000} disabled={disabled}/></label>
        {error ? <p role="alert" className="feedback error">{error}</p> : null}
        <button className="primary" disabled={disabled}>{saving ? 'Хадгалж байна…' : 'Хадгалах'}</button>
    </form>;
}
