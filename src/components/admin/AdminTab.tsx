import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  addGrant,
  approveAdmin,
  approveExtraRequest,
  createAdmin,
  listAdmins,
  listExtraRequests,
  listPendingAdmins,
  rejectAdmin,
  rejectExtraRequest,
  removeAdmin,
  removeGrant,
  sendResetEmail,
  setAdminEnabled,
  updateGrant,
  type ExtraRequestDoc,
} from '../../lib/admins';
import { REGIONS } from '../../lib/regions';
import BatchClassroomImport from './BatchClassroomImport';
import ClassroomNameInput from './ClassroomNameInput';
import type { AdminGrant, AdminProfile, AdminRole, Series } from '../../types';

interface Props {
  profile: AdminProfile;
  series: Series[];
}

type GrantDraft = Omit<AdminGrant, 'id'>;

const defaultGrant = (profile: AdminProfile): GrantDraft =>
  profile.role === 'super'
    ? { role: 'region', region: '', classroom: '', seriesIds: [], recordSeriesIds: undefined }
    : {
        // 區域窗口只能建立自己區域的教室窗口，記錄範圍不超出自己可看的系列
        role: 'classroom',
        region: profile.region,
        classroom: '',
        seriesIds: [],
        recordSeriesIds: profile.recordSeriesIds ? [...profile.recordSeriesIds] : undefined,
      };

interface Approving {
  kind: 'pending' | 'extra';
  account: string;
  itemId?: string;
  email: string;
  role: AdminGrant['role'];
  scope: string[] | undefined;
}

export default function AdminTab({ profile, series }: Props) {
  const isSuper = profile.role === 'super';
  /** 區域窗口自己的記錄系列上限；undefined＝全部系列 */
  const recordLimit = isSuper ? undefined : profile.recordSeriesIds;
  const [admins, setAdmins] = useState<AdminProfile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 單一列操作進行中的 key，避免拒絕／啟停／重設／移除等按鈕連點 */
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [pass, setPass] = useState('');
  const [superAdmin, setSuperAdmin] = useState(false);
  const [grant, setGrant] = useState<GrantDraft>(() => defaultGrant(profile));
  const [approving, setApproving] = useState<Approving | null>(null);

  const [editingGrants, setEditingGrants] = useState<string | null>(null);
  const approvingRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const grantEditorRef = useRef<HTMLDivElement>(null);

  const scrollToId = (id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // 核准面板開在頁面最上方，按下核准後捲到面板，避免看起來沒動靜
  useEffect(() => {
    if (approving) {
      approvingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [approving]);
  useEffect(() => {
    if (editingGrants) {
      grantEditorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [editingGrants]);
  useEffect(() => {
    if (ok || error) {
      messageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [ok, error]);
  const [pending, setPending] = useState<AdminProfile[] | null>(null);
  const [extraDocs, setExtraDocs] = useState<ExtraRequestDoc[]>([]);

  const reload = useCallback(async () => {
    const jobs: Promise<unknown>[] = [
      listAdmins()
        .then((all) => {
          setAdmins(all);
        })
        .catch((e: unknown) => {
          setAdmins([]);
          setError('讀取管理員失敗：' + (e as Error).message);
        }),
      listPendingAdmins()
        .then(setPending)
        .catch(() => setPending([])),
    ];
    if (isSuper) {
      jobs.push(
        listExtraRequests()
          .then(setExtraDocs)
          .catch(() => setExtraDocs([]))
      );
    }
    await Promise.all(jobs);
  }, [isSuper]);

  /** 執行單一列操作：進行中停用該按鈕，資料重新載入後才恢復 */
  const runAction = async (
    key: string,
    action: () => Promise<void>,
    successMessage?: string
  ): Promise<boolean> => {
    if (actionBusy) return false;
    setActionBusy(key);
    setError(null);
    setOk(null);
    try {
      await action();
      if (successMessage) setOk(successMessage);
      await reload();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setActionBusy(null);
    }
  };

  useEffect(() => {
    reload();
  }, [reload]);

  const visible = useMemo(() => {
    if (!admins) return [];
    if (isSuper) return admins;
    return admins.filter((a) =>
      a.grants.some((g) => g.role === 'classroom' && g.region === profile.region)
    );
  }, [admins, isSuper, profile.region]);

  const pendingVisible = useMemo(() => {
    const list = pending ?? [];
    if (isSuper) return list;
    return list.filter(
      (p) => p.request?.role === 'classroom' && p.request.region === profile.region
    );
  }, [pending, isSuper, profile.region]);

  /** 區域窗口能停用／移除／編輯的對象：只有單一教室窗口權限且在自己區域（與規則一致） */
  const isOwnClassroomOnly = (a: AdminProfile) =>
    a.grants.length === 1 &&
    a.grants[0].role === 'classroom' &&
    a.grants[0].region === profile.region;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await createAdmin({
        email,
        name,
        pass,
        superAdmin,
        grants: superAdmin ? [] : [grant],
      });
      setOk(`已建立「${email}」。請把帳號與密碼轉交本人，登入後可自行改密碼。`);
      setEmail('');
      setName('');
      setPass('');
      setSuperAdmin(false);
      setGrant(defaultGrant(profile));
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAddGrant = async (target: AdminProfile, draft: GrantDraft): Promise<boolean> => {
    let added = false;
    const done = await runAction(`grant-add-${target.account}`, async () => {
      added = await addGrant(target.account, draft);
    });
    if (done) {
      setOk(
        added
          ? `已新增權限給「${target.email}」。`
          : `「${target.email}」已具備此權限，未重複新增。`
      );
    }
    return done;
  };

  const handleUpdateGrant = async (
    target: AdminProfile,
    grantId: string,
    draft: GrantDraft
  ): Promise<boolean> =>
    runAction(
      `grant-update-${target.account}-${grantId}`,
      () => updateGrant(target.account, grantId, draft),
      `已更新「${target.email}」的權限。`
    );

  const confirmApprove = async () => {
    if (!approving || busy) return;
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      let added = true;
      if (approving.kind === 'pending') {
        await approveAdmin(approving.account, approving.scope);
      } else if (approving.itemId) {
        added = await approveExtraRequest(approving.account, approving.itemId, approving.scope);
      }
      setOk(
        added
          ? `已核准 ${approving.email}。`
          : `${approving.email} 已具備此權限，未重複新增，申請已清除。`
      );
      setApproving(null);
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-home">
      <div className="admin-toolbar">
        <h2>{isSuper ? '管理員' : '教室窗口'}</h2>
        <div className="row-gap">
          {isSuper && extraDocs.length > 0 && (
            <button className="btn small" onClick={() => scrollToId('admin-extra')}>
              追加權限申請
            </button>
          )}
          {pendingVisible.length > 0 && (
            <button className="btn small" onClick={() => scrollToId('admin-pending')}>
              待核准申請（{pendingVisible.length}）
            </button>
          )}
          <button className="btn small" onClick={() => scrollToId('admin-existing')}>
            現有帳號
          </button>
          <button className="btn small" onClick={() => scrollToId('admin-batch')}>
            批次建立
          </button>
          <button className="btn small" onClick={() => scrollToId('admin-create')}>
            {isSuper ? '新增管理員' : '新增教室窗口'}
          </button>
        </div>
      </div>

      <div ref={messageRef}>
        {error && <p className="form-error">{error}</p>}
        {ok && <p className="form-ok">{ok}</p>}
      </div>

      {approving && (
        <div className="panel mb-16" ref={approvingRef}>
          <h3>
            核准 {approving.email}
            <span className="hint">（{approving.role === 'region' ? '區域窗口' : '教室窗口'}）</span>
          </h3>
          <div className="form-grid">
            <RecordScopeFields
              value={approving.scope}
              onChange={(scope) => setApproving({ ...approving, scope })}
              series={series}
            />
            <div className="field span2 row-gap">
              <button className="btn primary" disabled={busy} onClick={() => void confirmApprove()}>
                {busy ? '核准中…' : '確認核准'}
              </button>
              <button className="btn" onClick={() => setApproving(null)}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {isSuper && extraDocs.length > 0 && (
        <div className="panel mb-16" id="admin-extra">
          <h3>追加權限申請</h3>
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>電子郵件</th>
                  <th>申請內容</th>
                  <th>說明</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {extraDocs.flatMap((d) =>
                  d.items.map((it) => (
                    <tr key={`${d.uid}-${it.id}`}>
                      <td className="mono">{d.email}</td>
                      <td>{requestLabel(it, series)}</td>
                      <td className="hint">{it.note}</td>
                      <td className="ta-right">
                        <button
                          className="btn tiny primary"
                          disabled={busy || actionBusy !== null}
                          onClick={() => {
                            if (it.role === 'series') {
                              let added = false;
                              void runAction(`extra-approve-${d.uid}-${it.id}`, async () => {
                                added = await approveExtraRequest(d.uid, it.id);
                              }).then((done) => {
                                if (done) {
                                  setOk(
                                    added
                                      ? `已加入權限：${d.email}`
                                      : `${d.email} 已具備此權限，未重複新增，申請已清除。`
                                  );
                                }
                              });
                            } else {
                              setApproving({
                                kind: 'extra',
                                account: d.uid,
                                itemId: it.id,
                                email: d.email,
                                role: it.role,
                                scope: undefined,
                              });
                            }
                          }}
                        >
                          核准
                        </button>
                        <button
                          className="btn tiny ghost danger"
                          disabled={actionBusy !== null}
                          onClick={() => {
                            void runAction(`extra-reject-${d.uid}-${it.id}`, () =>
                              rejectExtraRequest(d.uid, it.id)
                            );
                          }}
                        >
                          拒絕
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {pendingVisible.length > 0 && (
        <div className="panel mb-16" id="admin-pending">
          <h3>待核准申請（{pendingVisible.length}）</h3>
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>電子郵件</th>
                  <th>姓名</th>
                  <th>申請權限</th>
                  <th>備註</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pendingVisible.map((p) => (
                  <tr key={p.account}>
                    <td className="mono">{p.email}</td>
                    <td>{p.name}</td>
                    <td>{p.request ? requestLabel(p.request, series) : '未填寫'}</td>
                    <td className="hint">{p.request?.note ?? ''}</td>
                    <td className="ta-right">
                      <button
                        className="btn tiny primary"
                        disabled={busy || actionBusy !== null}
                        onClick={() => {
                          if (isSuper && p.request && p.request.role !== 'series') {
                            setApproving({
                              kind: 'pending',
                              account: p.account,
                              email: p.email,
                              role: p.request.role,
                              scope: undefined,
                            });
                          } else {
                            // 區域窗口核准教室窗口：記錄範圍繼承自己可看的系列
                            void runAction(
                              `pending-approve-${p.account}`,
                              () =>
                                approveAdmin(
                                  p.account,
                                  recordLimit ? [...recordLimit] : undefined
                                ),
                              `已核准 ${p.email}。`
                            );
                          }
                        }}
                      >
                        核准
                      </button>
                      <button
                        className="btn tiny ghost danger"
                        disabled={actionBusy !== null}
                        onClick={() => {
                          if (!window.confirm(`拒絕並刪除 ${p.email} 的申請？`)) return;
                          void runAction(
                            `pending-reject-${p.account}`,
                            () => rejectAdmin(p.account),
                            `已拒絕 ${p.email}。`
                          );
                        }}
                      >
                        拒絕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="panel" id="admin-existing">
        <h3>現有帳號</h3>
        {admins === null ? (
          <p className="hint">載入中…</p>
        ) : visible.length === 0 ? (
          <p className="hint">沒有資料。</p>
        ) : (
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>電子郵件</th>
                  <th>姓名</th>
                  <th>權限</th>
                  <th>狀態</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visible.map((a) => (
                  <tr key={a.account}>
                    <td className="mono">{a.email}</td>
                    <td>{a.name}</td>
                    <td>
                      <span className="grant-list">
                        {summarize(a, series, isSuper ? undefined : profile.region).join('、')}
                      </span>
                    </td>
                    <td>
                      <span className={`state-dot ${a.enabled === false ? 'idle' : 'done'}`}>
                        {a.enabled === false ? '已停用' : '啟用中'}
                      </span>
                    </td>
                    <td className="ta-right">
                      {(isSuper || isOwnClassroomOnly(a)) && (
                        <button className="btn tiny" onClick={() => setEditingGrants(a.account)}>
                          權限
                        </button>
                      )}
                      {a.account !== profile.account && (
                        <>
                          {(isSuper || isOwnClassroomOnly(a)) && (
                            <button
                              className="btn tiny"
                              disabled={actionBusy !== null}
                              onClick={() =>
                                void runAction(`enabled-${a.account}`, () =>
                                  setAdminEnabled(a.account, a.enabled === false)
                                )
                              }
                            >
                              {a.enabled === false ? '啟用' : '停用'}
                            </button>
                          )}
                          {(isSuper || (!a.superAdmin && isOwnClassroomOnly(a))) && (
                          <button
                            className="btn tiny"
                            disabled={actionBusy !== null}
                            onClick={() => {
                              if (!window.confirm(`寄送密碼重設信到「${a.email}」？`)) return;
                              void runAction(
                                `reset-${a.account}`,
                                () => sendResetEmail(a.email),
                                `已寄出重設信到 ${a.email}。提醒對方：密碼重設信可能被歸到垃圾郵件，沒收到時請到垃圾郵件匣查看。`
                              );
                            }}
                          >
                            重設密碼
                          </button>
                          )}
                          {(isSuper || isOwnClassroomOnly(a)) && (
                            <button
                              className="btn tiny ghost danger"
                              disabled={actionBusy !== null}
                              onClick={() => {
                                if (!window.confirm(`移除「${a.email}」的管理權限？（登入帳號仍存在，但無法進入後台）`))
                                  return;
                                void runAction(`remove-${a.account}`, () =>
                                  removeAdmin(a.account)
                                );
                              }}
                            >
                              移除
                            </button>
                          )}
                        </>
                      )}
                      {a.account === profile.account && <span className="hint">目前登入中</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {editingGrants && (
          <div ref={grantEditorRef}>
          <GrantEditor
            key={editingGrants}
            target={visible.find((a) => a.account === editingGrants) ?? null}
            series={series}
            isSuper={isSuper}
            recordLimit={recordLimit}
            busy={actionBusy !== null}
            onAdd={async (draft) => {
              const target = visible.find((a) => a.account === editingGrants);
              return target ? handleAddGrant(target, draft) : false;
            }}
            onUpdate={async (grantId, draft) => {
              const target = visible.find((a) => a.account === editingGrants);
              return target ? handleUpdateGrant(target, grantId, draft) : false;
            }}
            onRemove={async (grantId) => {
              const target = visible.find((a) => a.account === editingGrants);
              if (!target) return false;
              return runAction(`grant-remove-${target.account}-${grantId}`, () =>
                removeGrant(target.account, grantId)
              );
            }}
            onClose={() => setEditingGrants(null)}
          />
          </div>
        )}
      </div>

      <div id="admin-batch">
      <BatchClassroomImport
        profile={profile}
        series={series}
        admins={admins ?? []}
        pending={pending ?? []}
        onDone={reload}
      />
      </div>

      <div className="panel mt-16" id="admin-create">
        <h3>{isSuper ? '新增管理員' : '新增教室窗口'}</h3>
        <form onSubmit={submit} className="form-grid">
          <label className="field">
            <span>電子郵件（登入帳號）</span>
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="例：tn01"
              required
            />
          </label>
          <label className="field">
            <span>姓名</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>登入密碼</span>
            <input className="input" value={pass} onChange={(e) => setPass(e.target.value)} required />
          </label>

          {isSuper && (
            <label className="checkline" style={{ alignSelf: 'end', paddingBottom: 8 }}>
              <input
                type="checkbox"
                checked={superAdmin}
                onChange={(e) => setSuperAdmin(e.target.checked)}
              />
              <span>總管理員（全權）</span>
            </label>
          )}

          {!superAdmin && (
            <GrantFields
              grant={grant}
              setGrant={setGrant}
              series={series}
              lockedRegion={isSuper ? '' : profile.region}
              allowedRoles={isSuper ? ['region', 'classroom', 'series'] : ['classroom']}
              recordLimit={recordLimit}
            />
          )}

          <div className="field span2" style={{ alignItems: 'flex-end' }}>
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? '建立中…' : '建立'}
            </button>
          </div>
        </form>
        <p className="hint">
          {isSuper
            ? '建立後可在「權限」再追加或編輯其他身分，同一個帳號登入後可切換。'
            : '教室窗口看所屬教室為自己教室的學員名單與學習記錄，記錄系列不超出你可看的範圍。'}
        </p>
      </div>
    </div>
  );
}

/**
 * 可查看學習記錄的系列。
 * value undefined＝全部系列；陣列＝只看清單內。
 * limit 有值時（區域窗口操作）只能從 limit 內勾選，沒有「全部」選項。
 */
function RecordScopeFields({
  value,
  onChange,
  series,
  limit,
}: {
  value: string[] | undefined;
  onChange: (v: string[] | undefined) => void;
  series: Series[];
  limit?: string[];
}) {
  const name = useId();
  const options = limit ? series.filter((s) => limit.includes(s.seriesId)) : series;
  const specified = value !== undefined;
  const toggle = (id: string) => {
    const cur = value ?? [];
    onChange(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  };
  return (
    <div className="field span2">
      <span>可查看學習記錄的系列</span>
      {!limit && (
        <div className="checkline span2">
          <label className="checkline">
            <input
              type="radio"
              name={name}
              checked={!specified}
              onChange={() => onChange(undefined)}
            />
            <span>全部系列（含之後新增）</span>
          </label>
          <label className="checkline">
            <input
              type="radio"
              name={name}
              checked={specified}
              onChange={() => onChange(options.map((s) => s.seriesId))}
            />
            <span>指定系列</span>
          </label>
        </div>
      )}
      {(limit || specified) && (
        <div className="checkline span2">
          {options.length === 0 ? (
            <span className="hint">尚未建立系列</span>
          ) : (
            options.map((s) => (
              <label key={s.seriesId} className="checkline">
                <input
                  type="checkbox"
                  checked={(value ?? []).includes(s.seriesId)}
                  onChange={() => toggle(s.seriesId)}
                />
                <span>{s.name}</span>
              </label>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function GrantFields({
  grant,
  setGrant,
  series,
  lockedRegion,
  allowedRoles,
  recordLimit,
}: {
  grant: GrantDraft;
  setGrant: (g: GrantDraft) => void;
  series: Series[];
  lockedRegion: string;
  allowedRoles: AdminGrant['role'][];
  recordLimit?: string[];
}) {
  const roleLabel = (r: AdminGrant['role']) =>
    r === 'region' ? '區域窗口' : r === 'classroom' ? '教室窗口' : '系列管理員';
  const changeRole = (role: AdminGrant['role']) => {
    if (role === 'series') {
      setGrant({ ...grant, role, region: '', classroom: '', recordSeriesIds: undefined });
    } else {
      setGrant({
        ...grant,
        role,
        region: lockedRegion || grant.region,
        classroom: role === 'classroom' ? grant.classroom : '',
        seriesIds: [],
        recordSeriesIds:
          grant.recordSeriesIds ?? (recordLimit ? [...recordLimit] : undefined),
      });
    }
  };
  return (
    <>
      {allowedRoles.length > 1 ? (
        <label className="field">
          <span>權限角色</span>
          <select
            className="select"
            value={grant.role}
            onChange={(e) => changeRole(e.target.value as AdminGrant['role'])}
          >
            {allowedRoles.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <label className="field">
          <span>權限角色</span>
          <input className="input" value={roleLabel(allowedRoles[0])} disabled />
        </label>
      )}

      {(grant.role === 'region' || grant.role === 'classroom') && (
        <label className="field">
          <span>區域</span>
          <select
            className="select"
            value={grant.region || lockedRegion}
            onChange={(e) => setGrant({ ...grant, region: e.target.value })}
            disabled={!!lockedRegion}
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

      {grant.role === 'classroom' && (
        <label className="field">
          <span>教室</span>
          <ClassroomNameInput
            region={grant.region || lockedRegion}
            value={grant.classroom}
            onChange={(v) => setGrant({ ...grant, classroom: v })}
          />
        </label>
      )}

      {grant.role === 'series' && (
        <div className="field span2">
          <span>可管理的系列</span>
          <div className="checkline span2">
            {series.length === 0 ? (
              <span className="hint">尚未建立系列</span>
            ) : (
              series.map((s) => (
                <label key={s.seriesId} className="checkline">
                  <input
                    type="checkbox"
                    checked={grant.seriesIds.includes(s.seriesId)}
                    onChange={() =>
                      setGrant({
                        ...grant,
                        seriesIds: grant.seriesIds.includes(s.seriesId)
                          ? grant.seriesIds.filter((x) => x !== s.seriesId)
                          : [...grant.seriesIds, s.seriesId],
                      })
                    }
                  />
                  <span>{s.name}</span>
                </label>
              ))
            )}
          </div>
        </div>
      )}

      {(grant.role === 'region' || grant.role === 'classroom') && (
        <RecordScopeFields
          value={grant.recordSeriesIds}
          onChange={(v) => setGrant({ ...grant, recordSeriesIds: v })}
          series={series}
          limit={recordLimit}
        />
      )}
    </>
  );
}

function GrantEditor({
  target,
  series,
  isSuper,
  recordLimit,
  busy,
  onAdd,
  onUpdate,
  onRemove,
  onClose,
}: {
  target: AdminProfile | null;
  series: Series[];
  isSuper: boolean;
  recordLimit?: string[];
  busy: boolean;
  onAdd: (draft: GrantDraft) => Promise<boolean>;
  onUpdate: (grantId: string, draft: GrantDraft) => Promise<boolean>;
  onRemove: (grantId: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [addDraft, setAddDraft] = useState<GrantDraft>({
    role: 'region',
    region: '',
    classroom: '',
    seriesIds: [],
    recordSeriesIds: undefined,
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<GrantDraft | null>(null);
  if (!target) return null;

  const startEdit = (g: AdminGrant) => {
    setEditingId(g.id);
    setEditDraft({
      role: g.role,
      region: g.region,
      classroom: g.classroom,
      seriesIds: [...g.seriesIds],
      // 區域窗口編輯時，舊資料的「全部」收斂為自己可看的範圍
      recordSeriesIds:
        g.recordSeriesIds ?? (recordLimit ? [...recordLimit] : undefined),
    });
  };

  return (
    <div className="grant-editor">
      <div className="section-head">
        <h3>
          {target.name}
          <span className="hint mono"> {target.email}</span>
        </h3>
        <button className="btn small" onClick={onClose}>
          關閉
        </button>
      </div>

      <ul className="grant-rows">
        {target.superAdmin && <li>總管理員（全權）</li>}
        {target.grants.map((g) => (
          <li key={g.id}>
            <span>{grantText(g, series)}</span>
            <span className="row-gap">
              <button className="btn tiny" disabled={busy} onClick={() => startEdit(g)}>
                編輯
              </button>
              {isSuper && (
                <button
                  className="btn tiny ghost danger"
                  disabled={busy}
                  onClick={() => void onRemove(g.id)}
                >
                  移除
                </button>
              )}
            </span>
          </li>
        ))}
        {!target.superAdmin && target.grants.length === 0 && <li className="hint">尚無權限</li>}
      </ul>

      {editingId && editDraft && (
        <div className="form-grid">
          {isSuper ? (
            <GrantFields
              grant={editDraft}
              setGrant={setEditDraft}
              series={series}
              lockedRegion=""
              allowedRoles={['region', 'classroom', 'series']}
            />
          ) : (
            <RecordScopeFields
              value={editDraft.recordSeriesIds}
              onChange={(v) => setEditDraft({ ...editDraft, recordSeriesIds: v })}
              series={series}
              limit={recordLimit}
            />
          )}
          <div className="field span2 row-gap">
            <button
              className="btn primary"
              disabled={busy}
              onClick={async () => {
                if (await onUpdate(editingId, editDraft)) {
                  setEditingId(null);
                  setEditDraft(null);
                }
              }}
            >
              {busy ? '儲存中…' : '儲存權限'}
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                setEditingId(null);
                setEditDraft(null);
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {isSuper && (
        <div className="form-grid">
          <GrantFields
            grant={addDraft}
            setGrant={setAddDraft}
            series={series}
            lockedRegion=""
            allowedRoles={['region', 'classroom', 'series']}
          />
          <div className="field span2">
            <button className="btn" disabled={busy} onClick={() => void onAdd(addDraft)}>
              {busy ? '處理中…' : '新增這個權限'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function recordScopeText(g: AdminGrant, series: Series[]): string {
  if (g.recordSeriesIds === undefined) return '全部系列';
  if (g.recordSeriesIds.length === 0) return '無';
  const names = series.filter((s) => g.recordSeriesIds?.includes(s.seriesId)).map((s) => s.name);
  return names.length ? names.join('、') : `${g.recordSeriesIds.length} 個系列`;
}

function grantText(g: AdminGrant, series: Series[]): string {
  if (g.role === 'series') {
    const names = series.filter((s) => g.seriesIds.includes(s.seriesId)).map((s) => s.name);
    return `系列管理員：${names.length ? names.join('、') : '未指定'}`;
  }
  if (g.role === 'region')
    return `區域窗口：${g.region}（記錄：${recordScopeText(g, series)}）`;
  return `教室窗口：${g.region}／${g.classroom}（記錄：${recordScopeText(g, series)}）`;
}

function summarize(a: AdminProfile, series: Series[], onlyRegion?: string): string[] {
  const out: string[] = [];
  if (a.pending) out.push('待核准');
  if (a.superAdmin && !onlyRegion) out.push('總管理員');
  for (const g of a.grants) {
    // 區域窗口只看自己區的教室窗口權限，不顯示對方其他身分
    if (onlyRegion && !(g.role === 'classroom' && g.region === onlyRegion)) continue;
    out.push(grantText(g, series));
  }
  return out.length ? out : ['無權限'];
}

function requestLabel(
  r: { role: AdminGrant['role']; region: string; classroom: string; seriesIds: string[] },
  series: Series[]
): string {
  if (r.role === 'series') {
    const names = series.filter((s) => r.seriesIds.includes(s.seriesId)).map((s) => s.name);
    return `系列管理員${names.length ? `：${names.join('、')}` : ''}`;
  }
  if (r.role === 'region') return `區域窗口（${r.region}）`;
  return `教室窗口（${r.region}／${r.classroom}）`;
}

export const _role = (r: AdminRole) => r;
