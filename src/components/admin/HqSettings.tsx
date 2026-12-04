import { useEffect, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { getHqStatus, setHqCode, type HqStatus } from '../../lib/hq';

interface LoginLog {
  id: string;
  at: number;
  result: string;
  owner: string;
}

const fmtDate = (ts?: number) => (ts ? new Date(ts).toLocaleString('zh-TW', { hour12: false }) : '');

/**
 * 總管理員設定 HQ 短碼，並查看 HQ 登入紀錄。
 * 短碼只存雜湊，後台看不到明文；更換後舊短碼立即失效。
 */
export default function HqSettings() {
  const [status, setStatus] = useState<HqStatus | null>(null);
  const [logs, setLogs] = useState<LoginLog[]>([]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      setStatus(await getHqStatus());
    } catch (e) {
      setError('讀取 HQ 狀態失敗：' + (e as Error).message);
    }
    try {
      const snap = await getDocs(
        query(collection(db, 'auditLogs'), where('actorUid', 'in', ['hq-viewer', 'anonymous']))
      );
      const rows = snap.docs
        .map((d) => {
          const x = d.data() as { at?: number; detail?: { result?: string }; owner?: string };
          return { id: d.id, at: x.at ?? 0, result: x.detail?.result ?? '', owner: x.owner ?? '' };
        })
        .sort((a, b) => b.at - a.at)
        .slice(0, 30);
      setLogs(rows);
    } catch (e) {
      setError('讀取登入紀錄失敗：' + (e as Error).message);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const handleSave = async () => {
    setError(null);
    setMessage(null);
    if (!/^[A-Za-z0-9]{4,20}$/.test(code)) {
      setError('短碼需為 4–20 碼英數字。');
      return;
    }
    if (!window.confirm('確定更換 HQ 短碼？舊短碼會立即失效。')) return;
    setBusy(true);
    try {
      await setHqCode(code);
      setCode('');
      setMessage('已更換 HQ 短碼。');
      await reload();
    } catch (e) {
      setError('更換失敗：' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const enabledText =
    status === null
      ? ''
      : status.enabled === null
        ? '尚未登入過（第一次登入後建立）'
        : status.enabled
          ? '啟用中'
          : '已停用（可到「管理員」頁面重新啟用）';

  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <h3>總部／指導法師（HQ）登入</h3>
      <p className="hint" style={{ marginTop: 6 }}>
        HQ 為共用帳號，以短碼登入。可看全部區域的學習紀錄與統計、課程的題目與正解；
        不能編輯課程、名單或權限，也看不到電話。
      </p>

      {status && (
        <ul className="hint" style={{ marginTop: 8, paddingLeft: 18 }}>
          <li>
            目前短碼：{status.configured ? `已設定（設定者：${status.ownerEmail}，${fmtDate(status.updatedAt)}）` : '尚未設定'}
          </li>
          <li>HQ 帳號：{enabledText}</li>
        </ul>
      )}

      <div className="row-gap" style={{ marginTop: 12 }}>
        <input
          className="input"
          style={{ width: 200 }}
          type="password"
          autoComplete="off"
          placeholder="新短碼（4–20 碼英數字）"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <button className="btn primary" onClick={handleSave} disabled={busy || !code}>
          {busy ? '更換中…' : '更換短碼'}
        </button>
      </div>
      {message && <p className="form-ok" style={{ marginTop: 8 }}>{message}</p>}
      {error && <p className="form-error" style={{ marginTop: 8 }}>{error}</p>}

      <h3 style={{ marginTop: 18 }}>HQ 登入紀錄（最近 30 筆）</h3>
      {logs.length === 0 ? (
        <p className="hint" style={{ marginTop: 6 }}>尚無紀錄。</p>
      ) : (
        <div className="table-scroll">
          <table className="admin-table compact">
            <thead>
              <tr>
                <th>時間</th>
                <th>結果</th>
                <th>歸屬（建立者）</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td>{fmtDate(l.at)}</td>
                  <td>{l.result === 'ok' ? '成功' : l.result === 'fail' ? '短碼錯誤' : l.result}</td>
                  <td>{l.owner || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
