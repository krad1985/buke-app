import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { downloadCsv } from '../../lib/csv';
import { listAllCourses } from '../../lib/coursesRepo';
import { loadRegionRecords } from '../../lib/progressRepo';
import { validPassedCount } from '../../lib/progress';
import { segmentSeconds } from '../../lib/format';
import {
  deleteStudent,
  deleteStudents,
  importRoster,
  isValidPhone,
  isVisibleToClassroom,
  listStudentsInRegion,
  normalizePhone,
  parseRosterFile,
  parseRosterText,
  saveStudent,
} from '../../lib/roster';
import { getPrefRegion, setPrefRegion } from '../../lib/adminPrefs';
import { logEvent, logEventConfirmed } from '../../lib/audit';
import { REGIONS } from '../../lib/regions';
import type { AdminProfile, Series, Student } from '../../types';
import type { RosterRow } from '../../lib/roster';

const EXPORT_STANDARD_KEYS = new Set([
  '區域', '學員代碼', '學員編號', '編號', '姓名', '學員姓名', '手機', '手機號碼', '電話',
  '母班', '母班行政組織', '所屬教室', '教室', '時段', '上課時段', '大組', '小組', '組別',
  '身份', '身份別', '身分', '系列',
]);
const extraKeysOf = (list: Student[]) =>
  [...new Set(list.flatMap((s) => Object.keys(s.extra ?? {})))].filter(
    (k) => !EXPORT_STANDARD_KEYS.has(k)
  );

const TEMPLATE_HEADER = ['學員代碼', '學員姓名', '母班行政組織', '所屬教室', '時段', '大組', '小組', '身份別', '手機'];

/** 篩選條件可選的欄位 */
const FILTER_FIELDS = [
  { key: 'assignedClassroom', label: '所屬教室' },
  { key: 'classSlot', label: '時段' },
  { key: 'groupLarge', label: '大組' },
  { key: 'groupSmall', label: '小組' },
  { key: 'classroom', label: '母班' },
  { key: 'role', label: '身份' },
  { key: 'series', label: '系列' },
] as const;
type FilterField = (typeof FILTER_FIELDS)[number]['key'];
interface FilterCond {
  field: FilterField | '';
  /** ''＝未選值；'__none'＝未設定；其餘為實際值（系列為 seriesId） */
  value: string;
}

export default function StudentTab({ profile, series }: { profile: AdminProfile; series: Series[] }) {
  const fixedRegion =
    profile.role === 'region' || profile.role === 'classroom' ? profile.region : '';
  const fixedClassroom = profile.role === 'classroom' ? profile.classroom : '';

  const [region, setRegion] = useState(fixedRegion || getPrefRegion());
  const [seriesId, setSeriesId] = useState('');
  const [students, setStudents] = useState<Student[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<{ rows: RosterRow[]; errors: string[] } | null>(null);
  const [search, setSearch] = useState('');
  /** 三個篩選條件（先選欄位、再選值，同時成立才顯示；不選就不生效） */
  const [conds, setConds] = useState<FilterCond[]>([
    { field: '', value: '' },
    { field: '', value: '' },
    { field: '', value: '' },
  ]);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<Student | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [listMessage, setListMessage] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editingRef = useRef<HTMLDivElement>(null);
  const editErrorRef = useRef<HTMLParagraphElement>(null);
  const listMessageRef = useRef<HTMLDivElement>(null);

  // 編輯面板在列表上方，從長列表下方按編輯時捲到面板
  const editingId = editing?.studentId;
  useEffect(() => {
    if (editingId) {
      editingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [editingId]);
  useEffect(() => {
    if (editError) {
      editErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [editError]);
  useEffect(() => {
    if (listMessage || listError) {
      listMessageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [listMessage, listError]);

  const reload = useCallback(() => {
    if (!region) {
      setStudents([]);
      return;
    }
    setStudents(null);
    listStudentsInRegion(region, fixedClassroom || undefined)
      .then((list) => {
        setStudents(list);
        setSelected([]);
      })
      .catch((e: unknown) => {
        setStudents([]);
        setListError('讀取名單失敗：' + (e as Error).message);
      });
  }, [region, fixedClassroom]);

  useEffect(() => {
    reload();
  }, [reload]);

  const resetParsed = () => {
    setParsed(null);
    setText('');
    setFileName('');
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setMessage(null);
    setError(null);
    try {
      setParsed(await parseRosterFile(file));
    } catch (e) {
      setParsed(null);
      setError('讀取檔案失敗：' + (e as Error).message);
    }
  };

  const handleText = (value: string) => {
    setText(value);
    setFileName('');
    setParsed(value.trim() ? parseRosterText(value) : null);
  };

  const handleTemplate = () => {
    downloadCsv(`學員名單範本_${region || '空白'}.csv`, [TEMPLATE_HEADER]);
  };

  const handleExportRoster = () => {
    if (filtered.length === 0) return;
    const extraKeys = extraKeysOf(filtered);
    const header = [
      '區域', '學員代碼', '姓名', '手機', '母班', '所屬教室', '時段', '大組', '小組', '身份',
      ...extraKeys, '系列',
    ];
    const body = filtered.map((s) => [
      region,
      s.studentId,
      s.name,
      s.phone ?? '',
      s.classroom,
      s.assignedClassroom ?? s.addedByClassroom ?? '',
      s.classSlot ?? '',
      s.groupLarge,
      s.groupSmall,
      s.role,
      ...extraKeys.map((k) => s.extra?.[k] ?? ''),
      s.seriesIds.map((id) => series.find((x) => x.seriesId === id)?.name ?? id).join('、'),
    ]);
    downloadCsv(`學員名單_${region}_${new Date().toISOString().slice(0, 10)}.csv`, [header, ...body]);
    logEvent({ action: 'roster.export', target: region, detail: { count: filtered.length } });
  };

  const handleImport = async () => {
    if (!parsed || parsed.rows.length === 0 || !region) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await importRoster(region, parsed.rows, {
        seriesId: seriesId || undefined,
        classroom: fixedClassroom || undefined,
      });
      const parts = [`已匯入 ${result.created} 筆到「${region}」`];
      if (seriesId) parts.push(`已加入系列「${series.find((s) => s.seriesId === seriesId)?.name ?? ''}」`);
      if (result.duplicates.length) parts.push(`檔案內重複代碼：${result.duplicates.join('、')}`);
      setMessage(parts.join('｜'));
      logEvent({
        action: 'roster.import',
        target: region,
        detail: { count: result.created, series: seriesId || '', source: fileName || 'paste' },
      });
      resetParsed();
      reload();
    } catch (e) {
      setError('匯入失敗：' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const filterByClassroom = useCallback(
    (list: Student[]) =>
      fixedClassroom ? list.filter((s) => isVisibleToClassroom(s, fixedClassroom)) : list,
    [fixedClassroom]
  );

  /** 學員某欄位的值（篩選比對用） */
  const fieldValue = useCallback((s: Student, field: FilterField): string => {
    switch (field) {
      case 'assignedClassroom':
        return s.assignedClassroom ?? s.addedByClassroom ?? '';
      case 'classSlot':
        return s.classSlot ?? '';
      case 'groupLarge':
        return s.groupLarge;
      case 'groupSmall':
        return s.groupSmall;
      case 'classroom':
        return s.classroom;
      case 'role':
        return s.role;
      case 'series':
        return '';
    }
  }, []);

  const matchCond = useCallback(
    (s: Student, cond: FilterCond): boolean => {
      if (!cond.field || !cond.value) return true;
      if (cond.field === 'series') {
        return cond.value === '__none'
          ? s.seriesIds.length === 0
          : s.seriesIds.includes(cond.value);
      }
      const v = fieldValue(s, cond.field);
      return cond.value === '__none' ? v === '' : v === cond.value;
    },
    [fieldValue]
  );

  const filtered = useMemo(() => {
    const q = search.trim();
    const roleRank = (role: string) => {
      const order = ['班長', '輔導員', '關懷員', '學員', '義工'];
      const i = order.findIndex((k) => role.includes(k));
      return i >= 0 ? i : role ? order.length : order.length + 1;
    };
    return filterByClassroom(students ?? [])
      .filter((s) => {
      if (!conds.every((c) => matchCond(s, c))) return false;
      if (!q) return true;
      return (
        s.name.includes(q) || s.studentId.includes(q) || (s.phone ?? '').includes(q)
      );
      })
      .sort(
        (a, b) =>
          // 時段優先；沒填時段的排在有時段的後面
          ((a.classSlot ?? '') === '' ? 1 : 0) - ((b.classSlot ?? '') === '' ? 1 : 0) ||
          (a.classSlot ?? '').localeCompare(b.classSlot ?? '') ||
          a.groupLarge.localeCompare(b.groupLarge) ||
          a.groupSmall.localeCompare(b.groupSmall) ||
          roleRank(a.role) - roleRank(b.role) ||
          (a.importOrder ?? Number.MAX_SAFE_INTEGER) -
            (b.importOrder ?? Number.MAX_SAFE_INTEGER) ||
          a.studentId.localeCompare(b.studentId)
      );
  }, [students, search, conds, matchCond, filterByClassroom]);

  /** 某欄位在名單裡出現過的值（篩選值選單用）；系列回傳 id 與名稱 */
  const valueOptions = useCallback(
    (field: FilterField): { value: string; label: string }[] => {
      if (field === 'series') {
        return series.map((x) => ({ value: x.seriesId, label: x.name }));
      }
      const values = [
        ...new Set(
          filterByClassroom(students ?? [])
            .map((s) => fieldValue(s, field))
            .filter(Boolean)
        ),
      ].sort((a, b) => a.localeCompare(b));
      return values.map((v) => ({ value: v, label: v }));
    },
    [students, series, filterByClassroom, fieldValue]
  );

  const setCond = (i: number, patch: Partial<FilterCond>) =>
    setConds((prev) => prev.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));

  /** 學員所屬系列名稱（匯出用；其餘以「其他系列」表示） */
  const seriesLabel = (s: Student) =>
    s.seriesIds
      .map((id) => series.find((x) => x.seriesId === id)?.name ?? '其他系列')
      .join('、');

  const allChecked = filtered.length > 0 && filtered.every((s) => selected.includes(s.studentId));

  const toggleAll = () => setSelected(allChecked ? [] : filtered.map((s) => s.studentId));
  const toggleOne = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const handleBatchDelete = async () => {
    if (selected.length === 0) return;
    if (!window.confirm(`刪除選取的 ${selected.length} 位學員（含學習進度）？`)) return;
    setBusy(true);
    setListMessage(null);
    setListError(null);
    try {
      const result = await deleteStudents(region, selected);
      const logged = await logEventConfirmed({
        action: 'roster.delete',
        target: region,
        detail: { count: result.deleted, exported: false },
      });
      const logWarn = logged ? '' : '（警告：操作紀錄寫入失敗，這次刪除不會出現在紀錄裡，請告知總管理員）';
      if (result.failed.length > 0) {
        setListError(
          `已刪除 ${result.deleted} 位，${result.failed.length} 位刪除失敗：` +
            result.failed.map((f) => `${f.studentId}（${f.message}）`).join('、') +
            logWarn
        );
      } else if (logWarn) {
        setListError(`已刪除 ${result.deleted} 位學員。${logWarn}`);
      } else {
        setListMessage(`已刪除 ${result.deleted} 位學員。`);
      }
    } catch (e) {
      setListError('刪除失敗：' + (e as Error).message);
    } finally {
      reload();
      setBusy(false);
    }
  };

  /**
   * 結業封存：先下載選取學員的完整資料（名單＋系列＋各課程進度），
   * 確認檔案已產生後才刪除，避免資料遺失。
   */
  const handleExportAndDelete = async () => {
    if (selected.length === 0) return;
    const chosen = (students ?? []).filter((s) => selected.includes(s.studentId));
    if (chosen.length === 0) return;

    setBusy(true);
    setListError(null);
    setListMessage(null);
    const loaded = await Promise.all([listAllCourses(), loadRegionRecords(region, chosen)]).catch(
      (e: unknown) => {
        setListError('讀取學習資料失敗，已取消，未刪除任何資料：' + (e instanceof Error ? e.message : String(e)));
        return null;
      }
    );
    if (!loaded) {
      setBusy(false);
      return;
    }
    const [courseList, records] = loaded;

    const extraKeys = extraKeysOf(chosen);
    const header = [
      '區域', '學員代碼', '姓名', '手機', '母班', '所屬教室', '時段', '大組', '小組', '身份', '系列',
      ...extraKeys,
      ...courseList.map((c) => `${c.title}（進度）`),
      '完課數', '學習時數(分)', '最後更新',
    ];
    const body = records.map((rec) => {
      const s = rec.student;
      let done = 0;
      let sec = 0;
      let last = 0;
      const cells = courseList.map((c) => {
        const p = rec.progress[c.courseId];
        const total = c.segments.length;
        const passed = validPassedCount(p?.passed, total);
        if (p) {
          sec += p.watchedSec ?? segmentSeconds(c.segments, p.passed);
          if (p.updatedAt > last) last = p.updatedAt;
        }
        if (total > 0 && passed >= total) {
          done += 1;
          return '完課';
        }
        return passed > 0 ? `${passed}/${total}` : '';
      });
      return [
        region,
        s.studentId,
        s.name,
        s.phone ?? '',
        s.classroom,
        s.assignedClassroom ?? s.addedByClassroom ?? '',
        s.classSlot ?? '',
        s.groupLarge,
        s.groupSmall,
        s.role,
        seriesLabel(s),
        ...extraKeys.map((k) => s.extra?.[k] ?? ''),
        ...cells,
        done,
        Math.round(sec / 60),
        last ? new Date(last).toLocaleString('zh-TW', { hour12: false }) : '',
      ];
    });

    const today = new Date().toISOString().slice(0, 10);
    downloadCsv(`結業封存_${region}_${today}_${chosen.length}人.csv`, [header, ...body]);

    const ok = window.confirm(
      `已下載 ${chosen.length} 位學員的封存檔。\n\n` +
        `確定要刪除這 ${chosen.length} 位學員的名單、登入資料與全部學習進度嗎？\n` +
        `刪除後無法復原。`
    );
    if (!ok) {
      setBusy(false);
      setListMessage(`已匯出 ${chosen.length} 位學員，尚未刪除。`);
      logEvent({ action: 'records.export', target: region, detail: { kind: '結業封存', rows: body.length, deleted: false } });
      return;
    }

    try {
      const result = await deleteStudents(region, selected);
      const logged = await logEventConfirmed({
        action: 'roster.delete',
        target: region,
        detail: { count: result.deleted, exported: true },
      });
      const logWarn = logged ? '' : '（警告：操作紀錄寫入失敗，這次刪除不會出現在紀錄裡，請告知總管理員）';
      if (result.failed.length > 0) {
        setListError(
          `封存檔已下載；已刪除 ${result.deleted} 位，${result.failed.length} 位刪除失敗：` +
            result.failed.map((f) => `${f.studentId}（${f.message}）`).join('、') +
            logWarn
        );
      } else if (logWarn) {
        setListError(`已匯出並刪除 ${result.deleted} 位學員。${logWarn}`);
      } else {
        setListMessage(`已匯出並刪除 ${result.deleted} 位學員。`);
      }
    } catch (e) {
      setListError('刪除失敗（封存檔已下載，可放心重試）：' + (e as Error).message);
    } finally {
      reload();
      setBusy(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    const name = editing.name.trim();
    if (!name) {
      setEditError('姓名不可空白。');
      return;
    }
    const rawPhone = (editing.phone ?? '').trim();
    const phone = rawPhone ? normalizePhone(rawPhone) : '';
    if (rawPhone && !isValidPhone(phone)) {
      setEditError('手機格式不對，請確認後再儲存。');
      return;
    }
    setBusy(true);
    setEditError(null);
    setListMessage(null);
    setListError(null);
    try {
      const original = students?.find((s) => s.studentId === editing.studentId);
      await saveStudent(
        { ...editing, name, phone, seriesIds: editing.seriesIds ?? [] },
        original?.phone
      );
      setEditing(null);
      setListMessage(`已儲存「${name}」。`);
      reload();
    } catch (e) {
      setEditError('儲存失敗：' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-home">
      <div className="admin-toolbar">
        <h2>學員名單</h2>
        {profile.role === 'super' ? (
          <label className="field inline">
            <span>區域</span>
            <select
              className="select"
              style={{ width: 130 }}
              value={region}
              onChange={(e) => {
                // 切換區域當下立即清空選取，避免新名單載入前誤刪新區域同代碼學員
                setSelected([]);
                setRegion(e.target.value);
                setPrefRegion(e.target.value);
              }}
            >
              <option value="">請選擇</option>
              {REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="hint">
            {region}
            {fixedClassroom ? `／${fixedClassroom}` : ''}
          </span>
        )}
      </div>

      {!region ? (
        <div className="panel empty-state">
          <p>請先選擇區域。</p>
        </div>
      ) : (
        <>
          <div className="panel">
            <div className="section-head">
              <h3>匯入名單</h3>
              <div className="row-gap">
                <button className="btn small" onClick={handleTemplate}>
                  下載範本
                </button>
                <label className="btn small">
                  選擇檔案
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv,.txt"
                    hidden
                    onChange={(e) => void handleFile(e.target.files?.[0])}
                  />
                </label>
              </div>
            </div>

            {series.length > 0 && (
              <label className="field inline mb-12">
                <span>加入系列</span>
                <select
                  className="select"
                  style={{ width: 180 }}
                  value={seriesId}
                  onChange={(e) => setSeriesId(e.target.value)}
                >
                  <option value="">不指定</option>
                  {series.map((s) => (
                    <option key={s.seriesId} value={s.seriesId}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div
              className={`dropzone ${fileName ? 'has-file' : ''}`}
              onClick={() => document.getElementById('roster-file')?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void handleFile(e.dataTransfer.files?.[0]);
              }}
            >
              <input
                id="roster-file"
                type="file"
                accept=".xlsx,.xls,.csv,.txt"
                hidden
                onChange={(e) => void handleFile(e.target.files?.[0])}
              />
              {fileName ? <strong>{fileName}</strong> : <span>把檔案拖進來，或點這裡選擇</span>}
            </div>

            <details className="paste-box">
              <summary>或用貼上</summary>
              <textarea
                className="input mono"
                rows={5}
                value={text}
                onChange={(e) => handleText(e.target.value)}
                placeholder={'學員代碼\t學員姓名\t母班行政組織\t所屬教室\t時段\t大組\t小組\t身份別\t手機'}
              />
            </details>

            {parsed && parsed.rows.length > 0 && (
              <div className="preview">
                <p className="hint">前 3 筆預覽</p>
                <div className="table-scroll">
                  <table className="admin-table compact">
                    <thead>
                      <tr>
                        <th>學員代碼</th>
                        <th>姓名</th>
                        <th>手機</th>
                        <th>母班</th>
                        <th>所屬教室</th>
                        <th>時段</th>
                        <th>大組</th>
                        <th>小組</th>
                        <th>身份</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parsed.rows.slice(0, 3).map((r) => (
                        <tr key={r.studentId}>
                          <td className="mono">{r.studentId}</td>
                          <td>{r.name}</td>
                          <td className="mono">{r.phone || '—'}</td>
                          <td>{r.classroom}</td>
                          <td>{r.assignedClassroom ?? (fixedClassroom || '—')}</td>
                          <td>{r.classSlot ?? '—'}</td>
                          <td>{r.groupLarge}</td>
                          <td>{r.groupSmall}</td>
                          <td>{r.role}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="row-gap mt-12">
              <button
                className="btn primary"
                onClick={handleImport}
                disabled={busy || !parsed || parsed.rows.length === 0}
              >
                {busy ? '匯入中…' : `匯入到「${region}」`}
              </button>
              {parsed && (
                <span className="hint">
                  {parsed.rows.length} 筆可匯入
                  {parsed.errors.length ? `，${parsed.errors.length} 筆有問題` : ''}
                </span>
              )}
            </div>

            {parsed && parsed.errors.length > 0 && (
              <ul className="error-list">
                {parsed.errors.slice(0, 8).map((e) => (
                  <li key={e}>{e}</li>
                ))}
                {parsed.errors.length > 8 && <li>…另有 {parsed.errors.length - 8} 筆</li>}
              </ul>
            )}
            {message && <p className="form-ok">{message}</p>}
            {error && <p className="form-error">{error}</p>}
          </div>

          {editing && (
            <div className="panel mt-16" ref={editingRef}>
              <div className="section-head">
                <h3>
                  編輯 {editing.name}
                  <span className="hint mono"> {editing.studentId}</span>
                </h3>
                <div className="row-gap">
                  <button
                    className="btn"
                    onClick={() => {
                      setEditing(null);
                      setEditError(null);
                    }}
                    disabled={busy}
                  >
                    取消
                  </button>
                  <button className="btn primary" onClick={handleSaveEdit} disabled={busy}>
                    儲存
                  </button>
                </div>
              </div>
              <div className="form-grid">
                <label className="field">
                  <span>姓名</span>
                  <input
                    className="input"
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>手機</span>
                  <input
                    className="input mono"
                    value={editing.phone ?? ''}
                    onChange={(e) => setEditing({ ...editing, phone: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>母班行政組織</span>
                  <input
                    className="input"
                    value={editing.classroom}
                    onChange={(e) => setEditing({ ...editing, classroom: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>所屬教室</span>
                  <input
                    className="input"
                    value={editing.assignedClassroom ?? editing.addedByClassroom ?? ''}
                    onChange={(e) => setEditing({ ...editing, assignedClassroom: e.target.value })}
                    placeholder="例：嘉義"
                    disabled={!!fixedClassroom}
                  />
                  {!!fixedClassroom && (
                    <span className="hint">所屬教室由區域窗口維護。</span>
                  )}
                </label>
                <label className="field">
                  <span>時段</span>
                  <input
                    className="input"
                    value={editing.classSlot ?? ''}
                    onChange={(e) => setEditing({ ...editing, classSlot: e.target.value })}
                    placeholder="例：週二上午"
                  />
                </label>
                <label className="field">
                  <span>大組</span>
                  <input
                    className="input"
                    value={editing.groupLarge}
                    onChange={(e) => setEditing({ ...editing, groupLarge: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>小組</span>
                  <input
                    className="input"
                    value={editing.groupSmall}
                    onChange={(e) => setEditing({ ...editing, groupSmall: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>身份</span>
                  <input
                    className="input"
                    value={editing.role}
                    onChange={(e) => setEditing({ ...editing, role: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>儲訓類別</span>
                  <input
                    className="input"
                    value={editing.extra?.['儲訓類別'] ?? ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        extra: { ...(editing.extra ?? {}), 儲訓類別: e.target.value },
                      })
                    }
                  />
                </label>
                <label className="field">
                  <span>初培重培</span>
                  <input
                    className="input"
                    value={editing.extra?.['初培重培'] ?? ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        extra: { ...(editing.extra ?? {}), 初培重培: e.target.value },
                      })
                    }
                  />
                </label>
                {series.length > 0 && (
                  <div className="field span2">
                    <span>可見系列</span>
                    <div className="checkline span2">
                      {series.map((s) => (
                        <label key={s.seriesId} className="checkline">
                          <input
                            type="checkbox"
                            checked={editing.seriesIds.includes(s.seriesId)}
                            onChange={() =>
                              setEditing({
                                ...editing,
                                seriesIds: editing.seriesIds.includes(s.seriesId)
                                  ? editing.seriesIds.filter((x) => x !== s.seriesId)
                                  : [...editing.seriesIds, s.seriesId],
                              })
                            }
                          />
                          <span>{s.name}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              {editError && (
                <p className="form-error" ref={editErrorRef}>
                  {editError}
                </p>
              )}
            </div>
          )}

          <div className="panel mt-16">
            <div className="section-head">
              <h3>
                {region}（{filtered.length} 人）
              </h3>
              <div className="row-gap">
                {selected.length > 0 && (
                  <>
                    <button className="btn small primary" onClick={handleExportAndDelete} disabled={busy}>
                      匯出並刪除（{selected.length}）
                    </button>
                    <button className="btn small danger" onClick={handleBatchDelete} disabled={busy}>
                      直接刪除（{selected.length}）
                    </button>
                  </>
                )}
                <input
                  className="input"
                  style={{ width: 220 }}
                  placeholder="搜尋代碼 / 姓名 / 手機"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <button className="btn small" onClick={handleExportRoster} disabled={filtered.length === 0}>
                  匯出名單
                </button>
              </div>
            </div>
            <div className="row-gap" style={{ margin: '10px 0 14px' }}>
              <span className="hint">篩選</span>
                {conds.map((cond, i) => (
                  <span key={i} className="row-gap" style={{ gap: 4 }}>
                    <select
                      className="select"
                      style={{ width: 110 }}
                      value={cond.field}
                      onChange={(e) =>
                        setCond(i, { field: e.target.value as FilterField | '', value: '' })
                      }
                      aria-label={`篩選條件${i + 1}欄位`}
                    >
                      <option value="">篩選欄位</option>
                      {FILTER_FIELDS.filter(
                        (f) =>
                          !(f.key === 'assignedClassroom' && fixedClassroom) &&
                          conds.every((c, idx) => idx === i || c.field !== f.key)
                      ).map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                    <select
                      className="select"
                      style={{ width: 140 }}
                      value={cond.value}
                      disabled={!cond.field}
                      onChange={(e) => setCond(i, { value: e.target.value })}
                      aria-label={`篩選條件${i + 1}值`}
                    >
                      <option value="">全部</option>
                      {cond.field &&
                        valueOptions(cond.field).map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      {cond.field && <option value="__none">未設定</option>}
                    </select>
                  </span>
                ))}
              {conds.some((c) => c.field && c.value) && (
                <button
                  className="btn small ghost"
                  onClick={() =>
                    setConds([
                      { field: '', value: '' },
                      { field: '', value: '' },
                      { field: '', value: '' },
                    ])
                  }
                >
                  清除篩選
                </button>
              )}
            </div>

            <div ref={listMessageRef}>
              {listMessage && <p className="form-ok">{listMessage}</p>}
              {listError && <p className="form-error">{listError}</p>}
            </div>

            {students === null ? (
              <p className="hint">載入中…</p>
            ) : filtered.length === 0 ? (
              <p className="hint">沒有資料。</p>
            ) : (
              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th className="check-col">
                        <input type="checkbox" checked={allChecked} onChange={toggleAll} aria-label="全選" />
                      </th>
                      <th>學員代碼</th>
                      <th>姓名</th>
                      <th>手機</th>
                      <th>母班</th>
                      <th>所屬教室</th>
                      <th>時段</th>
                      <th>大組</th>
                      <th>小組</th>
                      <th>身份</th>
                      <th>儲訓類別</th>
                      <th>初培重培</th>
                      <th>系列</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((s) => (
                      <tr key={s.studentId}>
                        <td className="check-col">
                          <input
                            type="checkbox"
                            checked={selected.includes(s.studentId)}
                            onChange={() => toggleOne(s.studentId)}
                            aria-label={`選取 ${s.name}`}
                          />
                        </td>
                        <td className="mono">{s.studentId}</td>
                        <td>
                          <strong>{s.name}</strong>
                        </td>
                        <td className="mono">{s.phone || ''}</td>
                        <td>{s.classroom}</td>
                        <td>{s.assignedClassroom ?? s.addedByClassroom ?? ''}</td>
                        <td>{s.classSlot ?? ''}</td>
                        <td>{s.groupLarge}</td>
                        <td>{s.groupSmall}</td>
                        <td>{s.role}</td>
                        <td>{s.extra?.['儲訓類別'] ?? ''}</td>
                        <td>{s.extra?.['初培重培'] ?? ''}</td>
                        <td>
                          {s.seriesIds.length > 0 ? (
                            s.seriesIds.map((id) => (
                              <span key={id} className="chip subtle">
                                {series.find((x) => x.seriesId === id)?.name ?? '其他系列'}
                              </span>
                            ))
                          ) : (
                            <span className="hint">未指定</span>
                          )}
                        </td>
                        <td className="ta-right">
                          <button
                            className="btn tiny"
                            disabled={busy}
                            onClick={() => {
                              setEditError(null);
                              setEditing({ ...s });
                            }}
                          >
                            編輯
                          </button>
                          <button
                            className="btn tiny ghost danger"
                            disabled={busy}
                            onClick={async () => {
                              if (!window.confirm(`刪除「${s.name}」的名單與學習進度？`)) return;
                              setBusy(true);
                              setListMessage(null);
                              setListError(null);
                              try {
                                await deleteStudent(s.region, s.studentId);
                                const logged = await logEventConfirmed({
                                  action: 'roster.delete',
                                  target: s.region,
                                  detail: { count: 1, exported: false, studentId: s.studentId, name: s.name },
                                });
                                if (logged) {
                                  setListMessage(`已刪除「${s.name}」。`);
                                } else {
                                  setListError(
                                    `已刪除「${s.name}」。（警告：操作紀錄寫入失敗，這次刪除不會出現在紀錄裡，請告知總管理員）`
                                  );
                                }
                              } catch (e) {
                                setListError('刪除失敗：' + (e as Error).message);
                              } finally {
                                reload();
                                setBusy(false);
                              }
                            }}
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
        </>
      )}
    </div>
  );
}
