import { useEffect, useMemo, useState } from 'react';
import { loadStats, recomputeStats, type StatsDoc } from '../../lib/hq';

const fmtDate = (ts?: number) => (ts ? new Date(ts).toLocaleString('zh-TW', { hour12: false }) : '');
const pct = (n: number) => `${n.toFixed(1)}%`;
/** 課程代號：C01、C02…（與學習記錄頁一致） */
const codeOf = (i: number) => `C${String(i + 1).padStart(2, '0')}`;

/**
 * 統計頁：讀取 Cloud Function 產生的 stats/current（不含個資）。
 * 可依系列篩選；超管可立即重算；HQ 唯讀。
 */
export default function StatsTab({ canRecompute }: { canRecompute: boolean }) {
  /** undefined＝載入中；null＝尚未產生 */
  const [stats, setStats] = useState<StatsDoc | null | undefined>(undefined);
  const [seriesId, setSeriesId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      setStats(await loadStats());
    } catch (e) {
      setStats(null);
      setError('讀取統計失敗：' + (e as Error).message);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const handleRecompute = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await recomputeStats();
      setMessage(`已重算：${r.students} 位學員、${r.courses} 門上架課程。`);
      await reload();
    } catch (e) {
      setError('重算失敗：' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const seriesRows = useMemo(
    () =>
      stats
        ? Object.entries(stats.bySeries).sort((a, b) => a[1].name.localeCompare(b[1].name))
        : [],
    [stats]
  );

  const courseRows = useMemo(
    () =>
      stats
        ? Object.entries(stats.byCourse)
            .filter(([, c]) => !seriesId || c.seriesId === seriesId)
            .sort((a, b) => a[1].seriesName.localeCompare(b[1].seriesName) || a[1].title.localeCompare(b[1].title))
        : [],
    [stats, seriesId]
  );

  const regionRows = stats ? Object.entries(stats.byRegion).sort((a, b) => a[0].localeCompare(b[0])) : [];

  /** 數字卡：全部系列用總計，選了系列則用該系列的數字 */
  const card = useMemo(() => {
    if (!stats) return null;
    if (!seriesId) {
      return {
        label: '全部系列',
        students: stats.totals.students,
        courses: stats.totals.courses,
        enrolled: stats.totals.enrolled,
        completed: stats.totals.completed,
        inProgress: stats.totals.inProgress,
        rate: stats.totals.rate,
      };
    }
    const s = stats.bySeries[seriesId];
    if (!s) return null;
    return {
      label: s.name,
      students: s.students,
      courses: courseRows.length,
      enrolled: s.enrolled,
      completed: s.completed,
      inProgress: s.inProgress,
      rate: s.rate,
    };
  }, [stats, seriesId, courseRows.length]);

  return (
    <div className="admin-home">
      <div className="admin-toolbar">
        <h2>統計</h2>
        <div className="row-gap">
          <select
            className="select"
            style={{ width: 180 }}
            value={seriesId}
            onChange={(e) => setSeriesId(e.target.value)}
            aria-label="依系列篩選"
            disabled={!stats}
          >
            <option value="">全部系列</option>
            {seriesRows.map(([id, s]) => (
              <option key={id} value={id}>
                {s.name}
              </option>
            ))}
          </select>
          {canRecompute && (
            <button className="btn small" onClick={handleRecompute} disabled={busy}>
              {busy ? '重算中…' : '立即重算'}
            </button>
          )}
        </div>
      </div>

      {error && <p className="form-error">{error}</p>}
      {message && <p className="form-ok">{message}</p>}

      {stats === undefined ? (
        <p className="hint">載入中…</p>
      ) : stats === null ? (
        <div className="panel empty-state">
          <p>尚未產生統計。系統每 60 分鐘自動更新{canRecompute ? '，或可按「立即重算」。' : '。'}</p>
        </div>
      ) : (
        <>
          <p className="hint">統計時間：{fmtDate(stats.generatedAt)}（每 60 分鐘自動更新）</p>

          {card && (
            <div className="panel mt-12">
              <h3 className="mb-12">{card.label}</h3>
              <div className="stat-grid">
                <div className="stat-card">
                  <span className="hint">學員數</span>
                  <strong className="stat-num">{card.students}</strong>
                </div>
                <div className="stat-card">
                  <span className="hint">上架課程</span>
                  <strong className="stat-num">{card.courses}</strong>
                </div>
                <div className="stat-card">
                  <span className="hint">應完課人次</span>
                  <strong className="stat-num">{card.enrolled}</strong>
                </div>
                <div className="stat-card">
                  <span className="hint">已完課</span>
                  <strong className="stat-num">{card.completed}</strong>
                </div>
                <div className="stat-card">
                  <span className="hint">進行中</span>
                  <strong className="stat-num">{card.inProgress}</strong>
                </div>
                <div className="stat-card primary">
                  <span className="hint">完課率</span>
                  <strong className="stat-num">{pct(card.rate)}</strong>
                </div>
              </div>
            </div>
          )}

          {!seriesId && seriesRows.length > 0 && (
            <div className="panel mt-16">
              <h3>各系列</h3>
              <div className="table-scroll">
                <table className="admin-table compact">
                  <thead>
                    <tr>
                      <th>系列</th>
                      <th className="ta-right">學員</th>
                      <th className="ta-right">應完課</th>
                      <th className="ta-right">已完課</th>
                      <th className="ta-right">進行中</th>
                      <th className="ta-right">完課率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {seriesRows.map(([id, s]) => (
                      <tr key={id} className="row-link" onClick={() => setSeriesId(id)}>
                        <td>{s.name}</td>
                        <td className="mono">{s.students}</td>
                        <td className="mono">{s.enrolled}</td>
                        <td className="mono">{s.completed}</td>
                        <td className="mono">{s.inProgress}</td>
                        <td className="mark-cell strong">{pct(s.rate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="panel mt-16">
            <h3>各課程</h3>
            <div className="table-scroll">
              <table className="admin-table compact">
                <thead>
                  <tr>
                    <th>代號</th>
                    <th>系列</th>
                    <th>課程</th>
                    <th className="ta-right">應完課</th>
                    <th className="ta-right">已完課</th>
                    <th className="ta-right">進行中</th>
                    <th className="ta-right">完課率</th>
                    <th className="ta-right">觀看時數（分）</th>
                  </tr>
                </thead>
                <tbody>
                  {courseRows.length === 0 && (
                    <tr>
                      <td colSpan={8} className="hint">沒有資料。</td>
                    </tr>
                  )}
                  {courseRows.map(([id, c], i) => (
                    <tr key={id}>
                      <td className="mono">{codeOf(i)}</td>
                      <td>{c.seriesName || '未指定'}</td>
                      <td>{c.title}</td>
                      <td className="mono">{c.enrolled}</td>
                      <td className="mono">{c.completed}</td>
                      <td className="mono">{c.inProgress}</td>
                      <td className="mark-cell strong">{pct(c.rate)}</td>
                      <td className="mono">{c.minutes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel mt-16">
            <h3>各區域（完課率）</h3>
            <div className="table-scroll">
              <table className="admin-table compact">
                <thead>
                  <tr>
                    <th>區域</th>
                    <th className="ta-right">學員</th>
                    <th>{seriesId ? '系列完課率' : '總完課率'}</th>
                    {courseRows.map(([id], i) => (
                      <th key={id} className="course-col" title={courseRows[i][1].title}>
                        {codeOf(i)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {regionRows.length === 0 && (
                    <tr>
                      <td colSpan={3 + courseRows.length} className="hint">沒有資料。</td>
                    </tr>
                  )}
                  {regionRows.map(([region, r]) => {
                    const scopeRate = seriesId
                      ? (() => {
                          const ids = courseRows.map(([cid]) => cid);
                          const en = ids.reduce((sum, cid) => sum + (r.byCourse[cid]?.enrolled ?? 0), 0);
                          const done = ids.reduce((sum, cid) => sum + (r.byCourse[cid]?.completed ?? 0), 0);
                          return en > 0 ? Math.round((done / en) * 1000) / 10 : 0;
                        })()
                      : r.rate;
                    return (
                      <tr key={region}>
                        <td>{region}</td>
                        <td className="mono">{r.students}</td>
                        <td className="mark-cell strong">{pct(scopeRate)}</td>
                        {courseRows.map(([id]) => {
                          const cell = r.byCourse[id];
                          return (
                            <td key={id} className="mark-cell">
                              {cell && cell.enrolled > 0 ? pct(cell.rate) : '—'}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="hint mt-8">
              完課率＝已完課人次 ÷ 應完課人次；只計算已上架課程，並依學員所屬系列計算應完課人次。
            </p>
          </div>
        </>
      )}
    </div>
  );
}
