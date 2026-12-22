import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { downloadCsv } from '../../lib/csv';
import { segmentSeconds } from '../../lib/format';
import { listAllCourses } from '../../lib/coursesRepo';
import { isVisibleToClassroom, listPublicStudentsInRegion, listStudentsInRegion } from '../../lib/roster';
import { loadRegionRecords, type StudentRecord } from '../../lib/progressRepo';
import { validPassedCount } from '../../lib/progress';
import { getPrefRegion, setPrefRegion } from '../../lib/adminPrefs';
import { logEvent } from '../../lib/audit';
import { REGIONS } from '../../lib/regions';
import type { AdminProfile, Course, Series, Student } from '../../types';

const fmtDate = (ts?: number) => (ts ? new Date(ts).toLocaleString('zh-TW', { hour12: false }) : '');
const pct = (done: number, base: number) => (base > 0 ? Math.round((done / base) * 100) : 0);
const today = () => new Date().toISOString().slice(0, 10);
/** 課程代號：C01、C02…（依系列內排序） */
const codeOf = (i: number) => `C${String(i + 1).padStart(2, '0')}`;

interface Row {
  studentId: string;
  name: string;
  classroom: string;
  assignedClassroom: string;
  classSlot: string;
  groupLarge: string;
  groupSmall: string;
  role: string;
  student: Student;
  cells: Record<string, string>;
  doneCount: number;
  minutes: number;
  lastUpdated: number;
}

interface GroupRow {
  classSlot: string;
  groupLarge: string;
  groupSmall: string;
  count: number;
  perCourse: Record<string, number>;
  done: number;
  total: number;
}

/** 一個系列區塊：只含該系列的課程，與有參加該系列的學員 */
interface Section {
  series: Series;
  courses: Course[];
  records: StudentRecord[];
  rows: Row[];
  groups: GroupRow[];
}

/** 依課程計算每位學員的完課狀況（只計算傳入的課程） */
function buildRows(courses: Course[], records: StudentRecord[]): Row[] {
  return records
    .map((rec) => {
      const cells: Record<string, string> = {};
      let doneCount = 0;
      let lastUpdated = 0;
      let totalSec = 0;
      for (const course of courses) {
        const p = rec.progress[course.courseId];
        const total = course.segments.length;
        const passed = validPassedCount(p?.passed, total);
        if (!p || passed === 0) {
          cells[course.courseId] = '';
        } else if (total > 0 && passed >= total) {
          cells[course.courseId] = '✓';
          doneCount += 1;
        } else {
          cells[course.courseId] = `${passed}/${total}`;
        }
        if (p) totalSec += p.watchedSec ?? segmentSeconds(course.segments, p.passed);
        if (p?.updatedAt && p.updatedAt > lastUpdated) lastUpdated = p.updatedAt;
      }
      return {
        studentId: rec.student.studentId,
        name: rec.student.name,
        classroom: rec.student.classroom,
        assignedClassroom: rec.student.assignedClassroom ?? rec.student.addedByClassroom ?? '',
        classSlot: rec.student.classSlot ?? '',
        groupLarge: rec.student.groupLarge,
        groupSmall: rec.student.groupSmall,
        role: rec.student.role,
        student: rec.student,
        cells,
        doneCount,
        minutes: Math.round(totalSec / 60),
        lastUpdated,
      };
    })
    .sort((a, b) => a.studentId.localeCompare(b.studentId) || a.name.localeCompare(b.name));
}

/** 小組完成度（只計算傳入的課程與學員） */
function buildGroups(courses: Course[], records: StudentRecord[]): GroupRow[] {
  const map = new Map<string, GroupRow>();
  for (const rec of records) {
    const g = rec.student;
    const key = `${g.classSlot ?? ''}|${g.groupLarge}|${g.groupSmall}`;
    const row =
      map.get(key) ??
      ({ classSlot: g.classSlot ?? '', groupLarge: g.groupLarge, groupSmall: g.groupSmall, count: 0, perCourse: {}, done: 0, total: 0 } as GroupRow);
    row.count += 1;
    for (const course of courses) {
      const passed = validPassedCount(rec.progress[course.courseId]?.passed, course.segments.length);
      const complete = course.segments.length > 0 && passed >= course.segments.length;
      row.total += 1;
      if (complete) {
        row.done += 1;
        row.perCourse[course.courseId] = (row.perCourse[course.courseId] ?? 0) + 1;
      }
    }
    map.set(key, row);
  }
  return [...map.values()].sort(
    (a, b) =>
      a.classSlot.localeCompare(b.classSlot) ||
      a.groupLarge.localeCompare(b.groupLarge) ||
      a.groupSmall.localeCompare(b.groupSmall)
  );
}

/** 課程代號對照（表格用代號，避免課程名稱太長破壞版面） */
function Legend({ courses }: { courses: Course[] }) {
  return (
    <p className="legend">
      {courses.map((c, i) => (
        <span key={c.courseId}>
          <b>{codeOf(i)}</b> {c.title}
        </span>
      ))}
    </p>
  );
}

function SeriesSection({
  section,
  region,
  onlyRecorded,
}: {
  section: Section;
  region: string;
  onlyRecorded: boolean;
}) {
  const { series, courses, records, rows, groups } = section;
  const [view, setView] = useState<'records' | 'groups'>('records');

  const visibleRows = onlyRecorded
    ? rows.filter((r) => r.doneCount > 0 || Object.values(r.cells).some(Boolean))
    : rows;

  const handleExportGroups = () => {
    const header = [
      '區域', '時段', '大組', '小組', '人數',
      ...courses.map((_c, i) => `${codeOf(i)} 完成率%`),
      '總完成率%',
    ];
    const body = groups.map((g) => [
      region,
      g.classSlot,
      g.groupLarge,
      g.groupSmall,
      g.count,
      ...courses.map((c) => pct(g.perCourse[c.courseId] ?? 0, g.count)),
      pct(g.done, g.total),
    ]);
    const legend = [[''], ['代號對照'], ...courses.map((c, i) => [codeOf(i), c.title])];
    downloadCsv(`小組完成度_${series.name}_${region}_${today()}.csv`, [header, ...body, ...legend]);
    logEvent({ action: 'records.export', target: region, detail: { kind: '小組完成度', series: series.name, rows: body.length } });
  };

  const handleExport = () => {
    const header = [
      '區域', '學員代碼', '母班', '所屬教室', '時段', '大組', '小組', '身份', '姓名',
      ...courses.map((_c, i) => codeOf(i)),
      '完課數', '已學習時數(分)', '最後更新',
    ];
    const body = visibleRows.map((r) => [
      region,
      r.studentId,
      r.classroom,
      r.assignedClassroom,
      r.classSlot,
      r.groupLarge,
      r.groupSmall,
      r.role,
      r.name,
      ...courses.map((c) => r.cells[c.courseId] ?? ''),
      r.doneCount,
      r.minutes,
      fmtDate(r.lastUpdated),
    ]);
    const legend = [[''], ['代號對照'], ...courses.map((c, i) => [codeOf(i), c.title])];
    downloadCsv(`學習記錄_${series.name}_${region}_${today()}.csv`, [header, ...body, ...legend]);
    logEvent({ action: 'records.export', target: region, detail: { kind: '總表', series: series.name, rows: body.length } });
  };

  const handleExportDetail = () => {
    const header = [
      '區域', '學員代碼', '姓名', '母班', '所屬教室', '時段', '大組', '小組', '身份', '儲訓類別', '初培重培',
      '系列', '課程', '狀態', '已通過段數', '總段數', '已學習時數(分)', '最後更新',
    ];
    const body: (string | number)[][] = [];
    const visibleIds = new Set(visibleRows.map((r) => r.studentId));
    for (const rec of records.filter((r) => visibleIds.has(r.student.studentId))) {
      for (const course of courses) {
        const p = rec.progress[course.courseId];
        const total = course.segments.length;
        const passed = validPassedCount(p?.passed, total);
        const sec = p?.watchedSec ?? (p ? segmentSeconds(course.segments, p.passed) : 0);
        body.push([
          region,
          rec.student.studentId,
          rec.student.name,
          rec.student.classroom,
          rec.student.assignedClassroom ?? rec.student.addedByClassroom ?? '',
          rec.student.classSlot ?? '',
          rec.student.groupLarge,
          rec.student.groupSmall,
          rec.student.role,
          rec.student.extra?.['儲訓類別'] ?? '',
          rec.student.extra?.['初培重培'] ?? '',
          series.name,
          course.title,
          total > 0 && passed >= total ? '完課' : passed > 0 ? '進行中' : '未開始',
          passed,
          total,
          Math.round(sec / 60),
          fmtDate(p?.updatedAt),
        ]);
      }
    }
    downloadCsv(`學習明細_${series.name}_${region}_${today()}.csv`, [header, ...body]);
    logEvent({ action: 'records.export', target: region, detail: { kind: '明細', series: series.name, rows: body.length } });
  };

  return (
    <div className="series-section">
      <div className="section-head">
        <div>
          <h3>{series.name}</h3>
          <p className="hint">
            學員 {records.length} 人・課程 {courses.length} 門
          </p>
        </div>
        <div className="row-gap">
          {view === 'records' ? (
            <>
              <button className="btn" onClick={handleExport} disabled={visibleRows.length === 0}>
                匯出總表
              </button>
              <button className="btn" onClick={handleExportDetail} disabled={visibleRows.length === 0}>
                匯出明細
              </button>
            </>
          ) : (
            <button className="btn" onClick={handleExportGroups} disabled={groups.length === 0}>
              匯出小組完成度
            </button>
          )}
        </div>
      </div>

      <div className="pill-group" role="group" aria-label="檢視">
        <button
          className={`pill ${view === 'records' ? 'active' : ''}`}
          aria-pressed={view === 'records'}
          onClick={() => setView('records')}
        >
          學習記錄
        </button>
        <button
          className={`pill ${view === 'groups' ? 'active' : ''}`}
          aria-pressed={view === 'groups'}
          onClick={() => setView('groups')}
        >
          小組完成度
        </button>
      </div>

      <Legend courses={courses} />

      {view === 'records' ? (
        visibleRows.length === 0 ? (
          <p className="hint mt-12">沒有資料。</p>
        ) : (
          <div className="table-scroll">
            <table className="admin-table compact">
              <thead>
                <tr>
                  <th>學員代碼</th>
                  <th>姓名</th>
                  <th>母班</th>
                  <th>所屬教室</th>
                  <th>時段</th>
                  <th>大組</th>
                  <th>小組</th>
                  <th>身份</th>
                  {courses.map((c, i) => (
                    <th key={c.courseId} className="course-col" title={c.title}>
                      {codeOf(i)}
                    </th>
                  ))}
                  <th>完課數</th>
                  <th>時數(分)</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.slice(0, 300).map((r) => (
                  <tr key={r.studentId}>
                    <td className="mono">{r.studentId}</td>
                    <td>
                      <strong>{r.name}</strong>
                    </td>
                    <td>{r.classroom}</td>
                    <td>{r.assignedClassroom}</td>
                    <td>{r.classSlot}</td>
                    <td>{r.groupLarge}</td>
                    <td>{r.groupSmall}</td>
                    <td>{r.role}</td>
                    {courses.map((c) => (
                      <td key={c.courseId} className="mark-cell">
                        {r.cells[c.courseId] || ''}
                      </td>
                    ))}
                    <td className="mono">{r.doneCount}</td>
                    <td className="mono">{r.minutes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visibleRows.length > 300 && <p className="hint">畫面只顯示前 300 筆，匯出會包含全部。</p>}
          </div>
        )
      ) : groups.length === 0 ? (
        <p className="hint mt-12">沒有資料。</p>
      ) : (
        <>
          <div className="table-scroll">
            <table className="admin-table compact">
              <thead>
                <tr>
                  <th>時段</th>
                  <th>大組</th>
                  <th>小組</th>
                  <th>人數</th>
                  {courses.map((c, i) => (
                    <th key={c.courseId} className="course-col" title={c.title}>
                      {codeOf(i)}
                    </th>
                  ))}
                  <th>總完成率</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={`${g.classSlot}-${g.groupLarge}-${g.groupSmall}`}>
                    <td>{g.classSlot || '—'}</td>
                    <td>{g.groupLarge || '—'}</td>
                    <td>{g.groupSmall || '—'}</td>
                    <td className="mono">{g.count}</td>
                    {courses.map((c) => (
                      <td key={c.courseId} className="mark-cell">
                        {pct(g.perCourse[c.courseId] ?? 0, g.count)}%
                      </td>
                    ))}
                    <td className="mark-cell strong">{pct(g.done, g.total)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint mt-8">
            完成率＝該組「已完課人數 ÷ 人數」；總完成率＝該組所有（人×課）中完課的比率。
          </p>
        </>
      )}
    </div>
  );
}

const FILTER_FIELDS = [
  { key: 'assignedClassroom', label: '所屬教室' },
  { key: 'classSlot', label: '時段' },
  { key: 'groupLarge', label: '大組' },
  { key: 'groupSmall', label: '小組' },
  { key: 'classroom', label: '母班' },
  { key: 'role', label: '身份' },
] as const;
type FilterField = (typeof FILTER_FIELDS)[number]['key'];
interface FilterCond {
  field: FilterField | '';
  value: string;
}

interface Props {
  profile: AdminProfile;
  /** 此帳號可見的系列（系列管理員只會拿到自己的系列） */
  series: Series[];
}

export default function RecordTab({ profile, series }: Props) {
  const fixedRegion =
    profile.role === 'region' || profile.role === 'classroom' ? profile.region : '';
  const fixedClassroom = profile.role === 'classroom' ? profile.classroom : '';
  const [region, setRegion] = useState(fixedRegion || getPrefRegion());
  const [courses, setCourses] = useState<Course[]>([]);
  const [records, setRecords] = useState<StudentRecord[] | null>(null);
  const [onlyRecorded, setOnlyRecorded] = useState(false);
  /** 三個篩選條件（先選欄位、再選值，同時成立才顯示；不選就不生效） */
  const [conds, setConds] = useState<FilterCond[]>([
    { field: '', value: '' },
    { field: '', value: '' },
    { field: '', value: '' },
  ]);
  const [activeSeriesId, setActiveSeriesId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listAllCourses()
      .then((all) => setCourses(all.filter((c) => c.isPublished)))
      .catch(() => setError('讀取課程失敗'));
  }, []);

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    if (!region) return;
    const seq = ++loadSeq.current;
    setBusy(true);
    setError(null);
    setRecords(null);
    try {
      // HQ 不讀 regions 名單（含電話），改讀不含電話的 rosterPublic
      const students =
        profile.role === 'hq'
          ? await listPublicStudentsInRegion(region)
          : await listStudentsInRegion(region, fixedClassroom || undefined);
      const scoped = fixedClassroom
        ? students.filter((s) => isVisibleToClassroom(s, fixedClassroom))
        : students;
      const loaded = await loadRegionRecords(region, scoped);
      if (loadSeq.current === seq) {
        setRecords(loaded);
        const failed = loaded.filter((r) => r.loadError).length;
        if (failed > 0) {
          setError(
            `警告：有 ${failed} 位學員的進度讀取失敗，畫面暫以未開始計算，請重新整理或稍後再試。`
          );
        }
      }
    } catch (e) {
      if (loadSeq.current !== seq) return;
      setError('讀取記錄失敗：' + (e instanceof Error ? e.message : String(e)));
      setRecords([]);
    } finally {
      if (loadSeq.current === seq) setBusy(false);
    }
  }, [region, profile.role, fixedClassroom]);

  // 進入頁面與切換區域時自動讀取，不需手動按鈕
  useEffect(() => {
    void load();
  }, [load]);

  const fieldValue = (student: StudentRecord['student'], field: FilterField): string => {
    switch (field) {
      case 'assignedClassroom':
        return student.assignedClassroom ?? student.addedByClassroom ?? '';
      case 'classSlot':
        return student.classSlot ?? '';
      case 'groupLarge':
        return student.groupLarge;
      case 'groupSmall':
        return student.groupSmall;
      case 'classroom':
        return student.classroom;
      case 'role':
        return student.role;
    }
  };
  const matchCond = (student: StudentRecord['student'], cond: FilterCond): boolean => {
    if (!cond.field || !cond.value) return true;
    const v = fieldValue(student, cond.field);
    return cond.value === '__none' ? v === '' : v === cond.value;
  };
  const valueOptions = (field: FilterField): string[] =>
    [...new Set((records ?? []).map((r) => fieldValue(r.student, field)).filter(Boolean))].sort(
      (a, b) => a.localeCompare(b)
    );
  const setCond = (i: number, patch: Partial<FilterCond>) =>
    setConds((prev) => prev.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));

  /** 依系列分區：只保留有上架課程的系列；學員只列出有參加該系列的人 */
  const sections = useMemo<Section[]>(() => {
    if (!records) return [];
    const out: Section[] = [];
    for (const s of series) {
      const secCourses = courses.filter((c) => c.seriesId === s.seriesId);
      if (secCourses.length === 0) continue;
      const secRecords = records.filter(
        (r) =>
          (r.student.seriesIds ?? []).includes(s.seriesId) &&
          conds.every((c) => matchCond(r.student, c))
      );
      out.push({
        series: s,
        courses: secCourses,
        records: secRecords,
        rows: buildRows(secCourses, secRecords),
        groups: buildGroups(secCourses, secRecords),
      });
    }
    // 未分類課程（未指定系列，或系列已被刪除）也要能看學習記錄
    const knownIds = new Set(series.map((s) => s.seriesId));
    const uncategorized = courses.filter((c) => !c.seriesId || !knownIds.has(c.seriesId));
    if (uncategorized.length > 0) {
      const secRecords = records.filter((r) => conds.every((c) => matchCond(r.student, c)));
      out.push({
        series: { seriesId: '__uncategorized', name: '未分類', sortOrder: Number.MAX_SAFE_INTEGER },
        courses: uncategorized,
        records: secRecords,
        rows: buildRows(uncategorized, secRecords),
        groups: buildGroups(uncategorized, secRecords),
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, courses, series, conds]);

  const active = sections.find((s) => s.series.seriesId === activeSeriesId) ?? sections[0] ?? null;

  return (
    <div className="admin-home">
      <div className="admin-toolbar">
        <h2>學習記錄</h2>
        <div className="row-gap">
          {profile.role !== 'region' && profile.role !== 'classroom' && (
            <label className="field inline">
              <span>區域</span>
              <select
                className="select"
                style={{ width: 120 }}
                value={region}
                onChange={(e) => {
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
          )}
          {busy && <span className="hint">讀取中…</span>}
        </div>
      </div>

      {!region ? (
        <div className="panel empty-state">
          <p>請先選擇區域。</p>
        </div>
      ) : (
        <>
          <div className="panel mb-16">
            <div className="row-gap" style={{ justifyContent: 'space-between' }}>
              <span className="hint">
                {region}・學員 {records?.length ?? 0} 人・系列 {sections.length} 個
              </span>
              <div className="row-gap">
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
                        valueOptions(cond.field).map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      {cond.field && <option value="__none">未設定</option>}
                    </select>
                  </span>
                ))}
              <label className="checkline">
                <input
                  type="checkbox"
                  checked={onlyRecorded}
                  onChange={(e) => setOnlyRecorded(e.target.checked)}
                />
                <span>只列有紀錄的學員</span>
              </label>
              </div>
            </div>
            {error && <p className="form-error mt-8">{error}</p>}
          </div>

          {records === null ? (
            <p className="hint">讀取中…</p>
          ) : sections.length === 0 ? (
            <div className="panel empty-state">
              <p>這個區域目前沒有可檢視的系列課程（若權限只指定部分系列，只會顯示該系列）。</p>
            </div>
          ) : (
            <>
              <div className="pill-group" role="group" aria-label="系列">
                {sections.map((sec) => (
                  <button
                    key={sec.series.seriesId}
                    className={`pill ${active?.series.seriesId === sec.series.seriesId ? 'active' : ''}`}
                    aria-pressed={active?.series.seriesId === sec.series.seriesId}
                    onClick={() => setActiveSeriesId(sec.series.seriesId)}
                  >
                    {sec.series.name}
                    <span className="pill-count">{sec.records.length}</span>
                  </button>
                ))}
              </div>
              {active && (
                <div className="panel mt-12">
                  <SeriesSection key={active.series.seriesId} section={active} region={region} onlyRecorded={onlyRecorded} />
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
