import { useState } from 'react';
import { addGrant, createAdmin, listAdmins, listPendingAdmins } from '../../lib/admins';
import { generatePassword, parseBatchFile, type BatchRow } from '../../lib/batchClassroom';
import { downloadCsv } from '../../lib/csv';
import { REGIONS } from '../../lib/regions';
import type { AdminGrant, AdminProfile, Series } from '../../types';

interface Props {
  profile: AdminProfile;
  series: Series[];
  admins: AdminProfile[];
  pending: AdminProfile[];
  onDone: () => void;
}

type RowKind = 'create' | 'existing' | 'already' | 'error';

interface PreviewRow extends BatchRow {
  kind: RowKind;
  note: string;
  existing?: AdminProfile;
  include: boolean;
}

interface ResultRow extends BatchRow {
  result: string;
  password: string;
}

const grantLabel = (g: AdminGrant): string =>
  g.role === 'region'
    ? `${g.region}區域窗口`
    : g.role === 'classroom'
      ? `${g.region}／${g.classroom}教室窗口`
      : '系列管理員';

export default function BatchClassroomImport({ profile, series, admins, pending, onDone }: Props) {
  const isSuper = profile.role === 'super';
  const [region, setRegion] = useState(isSuper ? '' : profile.region);
  const [scope, setScope] = useState<string[] | undefined>(
    isSuper ? undefined : profile.recordSeriesIds ? [...profile.recordSeriesIds] : undefined
  );
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [results, setResults] = useState<ResultRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');

  const classify = (
    parsed: BatchRow[],
    adminList: AdminProfile[] = admins,
    pendingList: AdminProfile[] = pending
  ): PreviewRow[] => {
    const byEmail = new Map(adminList.map((a) => [a.email.toLowerCase(), a]));
    const pendingEmails = new Set(pendingList.map((p) => p.email.toLowerCase()));
    // 模擬逐列處理：同一電子郵件在檔案中出現多次時，後列視為幫前列帳號追加教室
    const planned = new Map<
      string,
      { classrooms: string[]; existing?: AdminProfile; grantCount: number }
    >();
    return parsed.map((row) => {
      const base = { line: row.line, name: row.name, email: row.email, classroom: row.classroom, include: true };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) {
        return { ...base, kind: 'error' as const, note: '電子郵件格式不對', include: false };
      }
      if (!row.classroom) {
        return { ...base, kind: 'error' as const, note: '沒有填教室', include: false };
      }
      const existing = byEmail.get(row.email);
      const plan = planned.get(row.email);
      const classrooms = plan?.classrooms ?? [];
      const alreadyClassrooms = [
        ...(existing?.grants
          .filter((g) => g.role === 'classroom' && g.region === region)
          .map((g) => g.classroom) ?? []),
        ...classrooms,
      ];
      if (alreadyClassrooms.includes(row.classroom)) {
        return {
          ...base,
          kind: 'already' as const,
          note: `已是${region}／${row.classroom}教室窗口`,
          existing,
          include: false,
        };
      }
      if (pendingEmails.has(row.email) && !plan) {
        return {
          ...base,
          kind: 'error' as const,
          note: '此電子郵件有待核准申請，請先核准或拒絕',
          include: false,
        };
      }
      if (existing?.superAdmin && !plan) {
        return { ...base, kind: 'error' as const, note: '此帳號是總管理員，不需教室窗口權限', include: false };
      }
      const grantCountBefore = plan?.grantCount ?? existing?.grants.length ?? 0;
      // 區域窗口追加權限的規則只允許原有 1–3 個權限；總管理員不受此限
      if (!isSuper && (existing || plan) && (grantCountBefore < 1 || grantCountBefore > 3)) {
        return {
          ...base,
          kind: 'error' as const,
          note:
            grantCountBefore > 3
              ? `既有權限已 ${grantCountBefore} 個，區域窗口無法再追加，請聯絡總管理員`
              : '此帳號目前沒有權限，區域窗口無法追加，請聯絡總管理員',
          existing,
          include: false,
        };
      }
      planned.set(row.email, {
        classrooms: [...classrooms, row.classroom],
        existing,
        grantCount: grantCountBefore + 1,
      });
      if (existing || plan) {
        const who = existing
          ? `${existing.name || existing.email}（現有權限：${
              existing.grants.map(grantLabel).join('、') || '無'
            }${existing.enabled === false ? '，已停用' : ''}）`
          : '本檔案前列新建的帳號';
        return {
          ...base,
          kind: 'existing' as const,
          note: `既有帳號：${who}`,
          existing,
        };
      }
      return { ...base, kind: 'create' as const, note: '新建帳號' };
    });
  };

  const onFile = async (file: File) => {
    setError(null);
    setResults(null);
    if (!region) {
      setError('請先選擇區域。');
      return;
    }
    try {
      const parsed = await parseBatchFile(file);
      if (parsed.errors.length > 0 && parsed.rows.length === 0) {
        setRows(null);
        setError(parsed.errors.join('；'));
        return;
      }
      setRows(classify(parsed.rows));
    } catch (e) {
      setError('讀取檔案失敗：' + (e as Error).message);
    }
  };

  const run = async () => {
    if (!rows) return;
    if (isSuper && scope !== undefined && scope.length === 0) {
      setError('請至少勾選一個可查看學習記錄的系列，或改選「全部系列」。');
      return;
    }
    setBusy(true);
    setError(null);

    // 執行前重新讀取帳號狀態並重新分類，避免用上傳當下的舊預覽處理
    let currentRows: PreviewRow[];
    try {
      const [freshAdmins, freshPending] = await Promise.all([
        listAdmins(),
        listPendingAdmins(),
      ]);
      const freshRows = classify(rows, freshAdmins, freshPending).map((fresh, index) => ({
        ...fresh,
        // 狀態沒變的既有帳號列，保留使用者原本勾選與否
        include:
          fresh.kind === 'existing' && rows[index].kind === 'existing'
            ? rows[index].include
            : fresh.include,
      }));
      const changed = freshRows.some(
        (fresh, index) =>
          fresh.kind !== rows[index].kind ||
          fresh.note !== rows[index].note ||
          fresh.existing?.account !== rows[index].existing?.account ||
          fresh.existing?.enabled !== rows[index].existing?.enabled ||
          fresh.existing?.grants.length !== rows[index].existing?.grants.length
      );
      if (changed) {
        setRows(freshRows);
        setError('帳號狀態已變更，已依最新資料重新整理預覽，請確認後再按一次「確認建立」。');
        setBusy(false);
        return;
      }
      currentRows = freshRows;
    } catch (e) {
      setError('執行前重新讀取帳號失敗，尚未處理：' + (e as Error).message);
      setBusy(false);
      return;
    }

    const out: ResultRow[] = [];
    const createdAccounts = new Map<string, string>(); // email -> account（本批新建）
    const grant = (classroom: string) => ({
      role: 'classroom' as const,
      region,
      classroom,
      seriesIds: [] as string[],
      recordSeriesIds: scope ? [...scope] : undefined,
    });
    const todo = currentRows.filter((r) => r.include && (r.kind === 'create' || r.kind === 'existing'));
    let done = 0;
    for (const row of currentRows) {
      if (row.kind === 'error' || row.kind === 'already' || !row.include) {
        out.push({
          ...row,
          password: '',
          result: row.kind === 'already' ? '跳過：已是該教室窗口' : !row.include && row.kind === 'existing' ? '跳過：未勾選追加權限' : `未處理：${row.note}`,
        });
        continue;
      }
      done += 1;
      setProgress(`處理中 ${done}／${todo.length}：${row.email}`);
      try {
        if (row.kind === 'create') {
          const password = generatePassword();
          const uid = await createAdmin({
            email: row.email,
            name: row.name,
            pass: password,
            superAdmin: false,
            grants: [grant(row.classroom)],
          });
          createdAccounts.set(row.email, uid);
          out.push({ ...row, password, result: '已建立' });
        } else {
          const account = row.existing?.account ?? createdAccounts.get(row.email);
          if (!account) throw new Error('找不到帳號（前列建立可能失敗）');
          const added = await addGrant(account, grant(row.classroom));
          const disabledNote =
            row.existing?.enabled === false ? '；帳號仍為停用狀態，需另外啟用' : '';
          out.push({
            ...row,
            password: '',
            result: added
              ? `已加上教室窗口權限（密碼不變）${disabledNote}`
              : `已具備此權限，未重複新增${disabledNote}`,
          });
        }
      } catch (e) {
        const msg = (e as Error).message;
        out.push({
          ...row,
          password: '',
          result: `失敗：${msg.includes('email-already-in-use') ? '電子郵件已被註冊（可能有未核准或舊帳號）' : msg}`,
        });
      }
    }
    setResults(out);
    setRows(null);
    setProgress('');
    setBusy(false);
    onDone();
  };

  const downloadResults = () => {
    if (!results) return;
    downloadCsv(`教室窗口批次建立結果_${region}_${new Date().toISOString().slice(0, 10)}.csv`, [
      ['姓名', '電子郵件', '區域', '教室', '初始密碼', '結果'],
      ...results.map((r) => [r.name, r.email, region, r.classroom, r.password, r.result]),
    ]);
  };

  const counts = rows
    ? {
        create: rows.filter((r) => r.kind === 'create').length,
        existing: rows.filter((r) => r.kind === 'existing').length,
        already: rows.filter((r) => r.kind === 'already').length,
        error: rows.filter((r) => r.kind === 'error').length,
      }
    : null;

  return (
    <div className="panel mt-16">
      <h3>批次建立教室窗口</h3>
      <p className="hint">
        上傳 Excel／CSV，欄位「姓名、電子郵件、教室」，一區一批。
        初始密碼由系統產生，結果可下載轉交，教室窗口登入後自己改密碼。
        檔案裡已有帳號的人會挑出來，由你確認是否加上教室窗口權限。
      </p>
      <div className="form-grid">
        {isSuper ? (
          <label className="field">
            <span>區域</span>
            <select
              className="select"
              value={region}
              onChange={(e) => {
                setRegion(e.target.value);
                setRows(null);
                setResults(null);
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
          <div className="field">
            <span>區域</span>
            <span className="hint">{region}（你的區域）</span>
          </div>
        )}
        <div className="field">
          <span>範本</span>
          <button
            type="button"
            className="btn"
            onClick={() =>
              downloadCsv('教室窗口批次建立範本.csv', [
                ['姓名', '電子郵件', '教室'],
                ['王小明', 'example@example.com', '大順教室'],
              ])
            }
          >
            下載範本
          </button>
        </div>
        {isSuper && (
          <div className="field span2">
            <span>可查看學習記錄的系列</span>
            <div className="checkline span2">
              <label className="checkline">
                <input
                  type="radio"
                  name="batch-scope"
                  checked={scope === undefined}
                  onChange={() => setScope(undefined)}
                />
                <span>全部系列（含之後新增）</span>
              </label>
              <label className="checkline">
                <input
                  type="radio"
                  name="batch-scope"
                  checked={scope !== undefined}
                  onChange={() => setScope(series.map((s) => s.seriesId))}
                />
                <span>指定系列</span>
              </label>
            </div>
            {scope !== undefined && (
              <div className="checkline span2">
                {series.map((s) => (
                  <label key={s.seriesId} className="checkline">
                    <input
                      type="checkbox"
                      checked={scope.includes(s.seriesId)}
                      onChange={() =>
                        setScope(
                          scope.includes(s.seriesId)
                            ? scope.filter((x) => x !== s.seriesId)
                            : [...scope, s.seriesId]
                        )
                      }
                    />
                    <span>{s.name}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
        <label className="field span2">
          <span>上傳檔案</span>
          <input
            className="input"
            type="file"
            accept=".xlsx,.xls,.csv,.txt"
            disabled={busy || (isSuper && !region)}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onFile(f);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {error && <p className="form-error">{error}</p>}
      {progress && <p className="hint">{progress}</p>}

      {rows && counts && (
        <>
          <p className="hint">
            預覽：新建 {counts.create} 人、既有帳號 {counts.existing} 人、已是該教室窗口{' '}
            {counts.already} 人、格式錯誤 {counts.error} 列。既有帳號請逐列確認是否加上教室窗口權限。
          </p>
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>列</th>
                  <th>姓名</th>
                  <th>電子郵件</th>
                  <th>教室</th>
                  <th>處理方式</th>
                  <th>加上權限</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={`${r.line}-${r.email}-${i}`}>
                    <td>{r.line}</td>
                    <td>{r.name}</td>
                    <td className="mono">{r.email}</td>
                    <td>{r.classroom}</td>
                    <td className="hint">{r.note}</td>
                    <td>
                      {r.kind === 'existing' ? (
                        <input
                          type="checkbox"
                          checked={r.include}
                          onChange={(e) =>
                            setRows(rows.map((x, j) => (j === i ? { ...x, include: e.target.checked } : x)))
                          }
                        />
                      ) : r.kind === 'create' ? (
                        '新建'
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row-gap" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={busy} onClick={() => void run()}>
              {busy ? '處理中…' : '確認建立'}
            </button>
            <button className="btn" disabled={busy} onClick={() => setRows(null)}>
              取消
            </button>
          </div>
        </>
      )}

      {results && (
        <>
          <p className="hint">
            完成：已建立 {results.filter((r) => r.result === '已建立').length} 人、加上權限{' '}
            {results.filter((r) => r.result.startsWith('已加上')).length} 人、已具備權限{' '}
            {results.filter((r) => r.result.startsWith('已具備')).length} 人、跳過／失敗{' '}
            {
              results.filter(
                (r) =>
                  r.result !== '已建立' &&
                  !r.result.startsWith('已加上') &&
                  !r.result.startsWith('已具備')
              ).length
            }{' '}
            列。
            初始密碼只在這份結果裡，請下載保存後轉交本人。
          </p>
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>姓名</th>
                  <th>電子郵件</th>
                  <th>教室</th>
                  <th>初始密碼</th>
                  <th>結果</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => (
                  <tr key={`${r.line}-${r.email}-${i}`}>
                    <td>{r.name}</td>
                    <td className="mono">{r.email}</td>
                    <td>{r.classroom}</td>
                    <td className="mono">{r.password}</td>
                    <td className="hint">{r.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row-gap" style={{ marginTop: 12 }}>
            <button className="btn primary" onClick={downloadResults}>
              下載結果（含初始密碼）
            </button>
          </div>
        </>
      )}
    </div>
  );
}
