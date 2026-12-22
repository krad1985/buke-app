import { useState } from 'react';
import { findStudentsByLogin } from '../lib/roster';
import type { Student } from '../types';

interface Props {
  onBound: (student: Student) => void;
  onSkip: () => void;
  allowGuest: boolean;
}

export default function StudentGate({ onBound, onSkip, allowGuest }: Props) {
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 同一支電話對應多位學員時，讓學員選自己 */
  const [choices, setChoices] = useState<Student[] | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) {
      setError('請輸入學員代碼。');
      return;
    }
    setBusy(true);
    setError(null);
    setChoices(null);
    try {
      const list = await findStudentsByLogin(input.trim());
      if (list.length === 0) {
        setError('查不到這筆資料，請確認代碼是否正確。');
        return;
      }
      if (list.length > 1) {
        setChoices(list);
        return;
      }
      onBound(list[0]);
    } catch {
      setError('目前無法連線，請稍後再試。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gate">
      <div className="panel gate-card">
        <h1>開始上課</h1>
        <p className="hint">輸入學員代碼，學習進度會記錄在你的名下。</p>
        <form onSubmit={submit} className="login-form">
          <label className="field">
            <span>學員代碼</span>
            <input
              className="input mono"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="TW00100001"
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? '查詢中…' : '進入課程'}
          </button>
        </form>
        {choices && (
          <div className="gate-choices">
            <p className="hint">這個號碼對應多位學員，請選擇你自己：</p>
            {choices.map((s) => (
              <button
                key={`${s.region}/${s.studentId}`}
                type="button"
                className="btn gate-choice"
                onClick={() => onBound(s)}
              >
                {s.name}
                <span className="hint">
                  {s.region}
                  {s.assignedClassroom ? `／${s.assignedClassroom}` : ''}
                  {s.classSlot ? `／${s.classSlot}` : ''}
                </span>
              </button>
            ))}
            <button type="button" className="link-btn" onClick={() => setChoices(null)}>
              重新輸入
            </button>
          </div>
        )}
        {allowGuest && (
          <p className="gate-skip">
            <button type="button" className="link-btn" onClick={onSkip}>
              先看看課程
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
