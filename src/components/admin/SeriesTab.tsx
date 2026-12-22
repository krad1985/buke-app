import { useState } from 'react';
import { saveSeries, deleteSeries, newSeriesId } from '../../lib/series';
import { listAllCourses } from '../../lib/coursesRepo';
import { logEvent } from '../../lib/audit';
import type { Series } from '../../types';

interface Props {
  series: Series[];
  onChanged: () => void;
}

export default function SeriesTab({ series, onChanged }: Props) {
  const [name, setName] = useState('');
  const [sortOrder, setSortOrder] = useState(series.length + 1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await saveSeries({ seriesId: newSeriesId(), name, sortOrder });
      logEvent({ action: 'series.save', target: name });
      setName('');
      setSortOrder(sortOrder + 1);
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const rename = async (s: Series, input: HTMLInputElement) => {
    const v = input.value.trim();
    if (!v || v === s.name) {
      input.value = s.name;
      return;
    }
    setError(null);
    try {
      await saveSeries({ ...s, name: v });
      logEvent({ action: 'series.save', target: v });
      onChanged();
    } catch (err) {
      input.value = s.name;
      setError('系列改名失敗：' + (err as Error).message);
    }
  };

  const remove = async (s: Series) => {
    setError(null);
    try {
      const used = (await listAllCourses()).filter((c) => c.seriesId === s.seriesId);
      if (used.length > 0) {
        setError(
          `系列「${s.name}」還有 ${used.length} 門課程使用，請先把課程改到其他系列或刪除課程，再刪除系列。`
        );
        return;
      }
    } catch (err) {
      setError('檢查課程使用情形失敗，未刪除系列：' + (err as Error).message);
      return;
    }
    if (!window.confirm(`刪除系列「${s.name}」？`)) return;
    try {
      await deleteSeries(s.seriesId);
      logEvent({ action: 'series.delete', target: s.name });
      onChanged();
    } catch (err) {
      setError('刪除系列失敗：' + (err as Error).message);
    }
  };

  return (
    <div className="admin-home">
      <div className="admin-toolbar">
        <h2>系列課程</h2>
      </div>

      <div className="panel">
        <h3>現有系列</h3>
        {error && <p className="form-error">{error}</p>}
        {series.length === 0 ? (
          <p className="hint">還沒有系列。課程若未指定系列，所有學員都看得到。</p>
        ) : (
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>名稱</th>
                  <th>排序</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {series.map((s) => (
                  <tr key={s.seriesId}>
                    <td>
                      <input
                        className="input"
                        defaultValue={s.name}
                        onBlur={(e) => void rename(s, e.target)}
                      />
                    </td>
                    <td className="mono">{s.sortOrder}</td>
                    <td className="ta-right">
                      <button
                        className="btn tiny ghost danger"
                        onClick={() => void remove(s)}
                      >
                        刪除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel mt-16">
        <h3>新增系列</h3>
        <form onSubmit={add} className="form-grid">
          <label className="field">
            <span>名稱</span>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例：奢摩他儲"
            />
          </label>
          <label className="field">
            <span>排序</span>
            <input
              className="input narrow"
              type="number"
              value={sortOrder}
              onChange={(e) => setSortOrder(Number(e.target.value) || 0)}
            />
          </label>
          <div className="field" style={{ justifyContent: 'flex-end' }}>
            <button className="btn primary" type="submit" disabled={busy}>
              建立
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
