import { useEffect, useMemo, useRef, useState } from 'react';
import AdminLogin from './AdminLogin';
import AdminTab from './AdminTab';
import CourseTab from './CourseTab';
import PasswordTab from './PasswordTab';
import RecordTab from './RecordTab';
import SeriesTab from './SeriesTab';
import SettingsTab from './SettingsTab';
import StudentTab from './StudentTab';
import StatsTab from './StatsTab';
import CourseViewTab from './CourseViewTab';
import ClassroomNameInput from './ClassroomNameInput';
import { setAuditOwner } from '../../lib/audit';
import { addGrant, applyActive, loadProfile, logoutAdmin, roleLabel, submitExtraRequest, watchAuth, watchProfile } from '../../lib/admins';
import { listSeries } from '../../lib/series';
import { REGIONS } from '../../lib/regions';
import type { AdminGrant, AdminProfile, Series } from '../../types';

type TabId = 'series' | 'courses' | 'students' | 'records' | 'admins' | 'settings' | 'password' | 'stats' | 'hqCourses';

const TAB_LABELS: Record<TabId, string> = {
  stats: '統計',
  hqCourses: '課程檢視',
  series: '系列',
  courses: '課程管理',
  students: '學員名單',
  records: '學習記錄',
  admins: '管理員',
  settings: '設定',
  password: '我的密碼',
};

const TABS_BY_ROLE: Record<AdminProfile['role'], TabId[]> = {
  super: ['series', 'courses', 'students', 'records', 'stats', 'admins', 'settings', 'password'],
  hq: ['stats', 'hqCourses', 'records'],
  series: ['courses', 'password'],
  region: ['students', 'records', 'admins', 'password'],
  classroom: ['students', 'records', 'password'],
};

export default function AdminApp() {
  const [profile, setProfile] = useState<AdminProfile | null>(null);
  const [checking, setChecking] = useState(true);
  const [tab, setTab] = useState<TabId>('courses');
  const [series, setSeries] = useState<Series[]>([]);
  const [activeGrantId, setActiveGrantId] = useState<string | null>(null);
  const [reqOpen, setReqOpen] = useState(false);

  // HQ 的操作紀錄要帶上歸屬 email
  useEffect(() => {
    setAuditOwner(profile?.owner ?? '');
  }, [profile]);

  // 即時監聽自己的管理員文件：權限被改、停用、核准通過都立刻反映，不必重新登入
  const activeGrantIdRef = useRef<string | null>(null);
  const tabRef = useRef<TabId>('courses');
  useEffect(() => {
    let unsubProfile: (() => void) | null = null;
    let hadProfile = false;
    let firstSnapshot = true;
    const unsubAuth = watchAuth((uid) => {
      unsubProfile?.();
      unsubProfile = null;
      hadProfile = false;
      firstSnapshot = true;
      if (!uid) {
        setProfile(null);
        setChecking(false);
        return;
      }
      unsubProfile = watchProfile(
        uid,
        (raw) => {
          if (!raw) {
            // 剛註冊、文件還沒寫入時不要強制登出，否則會打斷註冊流程；
            // 原本有文件卻被刪除（權限被移除）才登出回登入畫面
            if (hadProfile) void logoutAdmin().catch(() => undefined);
            setProfile(null);
            setChecking(false);
            return;
          }
          hadProfile = true;
          if (raw.enabled === false && raw.pending !== true) {
            void logoutAdmin().catch(() => undefined);
            setProfile(null);
            setChecking(false);
            return;
          }
          // 保留目前身分與分頁；身分被移除或分頁不再可用時才切回預設
          const current = activeGrantIdRef.current;
          const keepActive =
            current === '__super'
              ? raw.superAdmin
              : !!current && raw.grants.some((g) => g.id === current);
          const nextActive = keepActive
            ? current
            : raw.superAdmin && !raw.grants.length
              ? '__super'
              : raw.grants[0]?.id ?? null;
          const next = applyActive(raw, nextActive);
          activeGrantIdRef.current = nextActive;
          setActiveGrantId(nextActive);
          setProfile(next);
          if (firstSnapshot || !TABS_BY_ROLE[next.role].includes(tabRef.current)) {
            tabRef.current = TABS_BY_ROLE[next.role][0];
            setTab(tabRef.current);
          }
          firstSnapshot = false;
          setChecking(false);
        },
        () => {
          setProfile(null);
          setChecking(false);
        }
      );
    });
    return () => {
      unsubProfile?.();
      unsubAuth();
    };
  }, []);

  const profileAccount = profile?.account;
  useEffect(() => {
    if (!profileAccount) return;
    listSeries()
      .then(setSeries)
      .catch(() => undefined);
  }, [profileAccount]);

  const reloadSeries = () => {
    listSeries()
      .then(setSeries)
      .catch(() => undefined);
  };

  const switchGrant = (id: string) => {
    if (!profile) return;
    const next = applyActive(profile, id);
    setProfile(next);
    activeGrantIdRef.current = id;
    setActiveGrantId(id);
    tabRef.current = TABS_BY_ROLE[next.role][0];
    setTab(tabRef.current);
  };

  const handleSignedIn = (p: AdminProfile) => {
    setProfile(p);
    activeGrantIdRef.current = p.superAdmin && !p.grants.length ? '__super' : p.grants[0]?.id ?? null;
    setActiveGrantId(activeGrantIdRef.current);
    tabRef.current = TABS_BY_ROLE[p.role][0];
    setTab(tabRef.current);
    reloadSeries();
  };

  const tabs = useMemo<TabId[]>(() => (profile ? TABS_BY_ROLE[profile.role] : []), [profile]);

  const mySeries = useMemo(
    () => (profile?.role === 'series' ? series.filter((s) => profile.seriesIds.includes(s.seriesId)) : series),
    [series, profile]
  );

  /** 學習記錄可看的系列：區域／教室窗口依權限設定收窄，未設定＝全部 */
  const recordSeries = useMemo(
    () =>
      profile &&
      (profile.role === 'region' || profile.role === 'classroom') &&
      profile.recordSeriesIds !== undefined
        ? series.filter((s) => profile.recordSeriesIds?.includes(s.seriesId))
        : series,
    [series, profile]
  );

  const options = useMemo(() => {
    if (!profile) return [];
    const list = profile.grants.map((g) => ({ id: g.id, label: grantLabel(g) }));
    return profile.superAdmin ? [{ id: '__super', label: '總管理員' }, ...list] : list;
  }, [profile]);

  if (checking) return <p className="hint">載入中…</p>;

  if (profile?.pending) {
    return (
      <div className="panel login-panel">
        <h1>等待核准</h1>
        <p className="hint">
          已收到你的申請（{profile.email}）。管理員核准後就能進入後台；核准前請稍候。
        </p>
        {profile.request && (
          <p className="hint">
            申請內容：{requestLabel(profile.request)}
            {profile.request.note ? `｜${profile.request.note}` : ''}
          </p>
        )}
        <p className="mt-16">
          <button className="btn" onClick={() => void logoutAdmin()}>
            登出
          </button>
        </p>
      </div>
    );
  }

  if (!profile) {
    return <AdminLogin onSignedIn={handleSignedIn} />;
  }

  return (
    <div className="admin-shell">
      <div className="admin-bar">
        <p className="admin-bar-title">管理後台</p>
        <nav className="tabs" aria-label="管理後台">
          {tabs.map((id) => (
            <button
              key={id}
              className={`tab ${tab === id ? 'active' : ''}`}
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => { tabRef.current = id; setTab(id); }}
            >
              {TAB_LABELS[id]}
            </button>
          ))}
        </nav>
        <div className="row-gap admin-account">
          <span className="hint">{profile.email || profile.name}</span>
          {options.length > 1 ? (
            <select
              className="select switcher"
              value={activeGrantId ?? options[0]?.id ?? ''}
              onChange={(e) => switchGrant(e.target.value)}
              aria-label="切換身分"
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  以「{o.label}」身分
                </option>
              ))}
            </select>
          ) : (
            <span className="hint">・{roleLabel(profile)}</span>
          )}
          {profile.role !== 'super' && profile.role !== 'hq' && (
            <button className="btn tiny" onClick={() => setReqOpen(true)}>
              申請權限
            </button>
          )}
          <button
            className="btn tiny ghost"
            onClick={() => {
              void logoutAdmin();
            }}
          >
            登出
          </button>
        </div>
      </div>

      {reqOpen && (
        <div className="panel mb-16">
          <ExtraRequestForm
            profile={profile}
            series={series}
            onClose={() => setReqOpen(false)}
            onGranted={async () => {
              const p = await loadProfile(profile.account);
              if (p) setProfile(applyActive(p, activeGrantId));
            }}
          />
        </div>
      )}

      {tab === 'series' && profile.role === 'super' && (
        <SeriesTab series={series} onChanged={reloadSeries} />
      )}
      {tab === 'courses' && (profile.role === 'super' || profile.role === 'series') && (
        <CourseTab profile={profile} series={mySeries} allSeries={series} />
      )}
      {tab === 'stats' && (profile.role === 'super' || profile.role === 'hq') && (
        <StatsTab canRecompute={profile.role === 'super'} />
      )}
      {tab === 'hqCourses' && profile.role === 'hq' && <CourseViewTab />}
      {tab === 'students' && <StudentTab profile={profile} series={mySeries} />}
      {tab === 'records' && <RecordTab profile={profile} series={recordSeries} />}
      {tab === 'admins' && (profile.role === 'super' || profile.role === 'region') && (
        <AdminTab profile={profile} series={series} />
      )}
      {tab === 'settings' && profile.role === 'super' && <SettingsTab />}
      {tab === 'password' && <PasswordTab profile={profile} onChanged={() => undefined} />}
    </div>
  );
}

function grantLabel(g: AdminProfile['grants'][number]): string {
  if (g.role === 'series') return `系列管理員（${g.seriesIds.length} 個系列）`;
  const scope =
    g.recordSeriesIds === undefined ? '' : `・記錄 ${g.recordSeriesIds.length} 系列`;
  if (g.role === 'region') return `區域窗口（${g.region}${scope}）`;
  return `教室窗口（${g.region}／${g.classroom}${scope}）`;
}

function requestLabel(r: NonNullable<AdminProfile['request']>): string {
  if (r.role === 'series') return '系列管理員';
  if (r.role === 'region') return `區域窗口（${r.region}）`;
  return `教室窗口（${r.region}／${r.classroom}）`;
}

function ExtraRequestForm({
  profile,
  series,
  onClose,
  onGranted,
}: {
  profile: AdminProfile;
  series: Series[];
  onClose: () => void;
  onGranted: () => Promise<void>;
}) {
  const [role, setRole] = useState<AdminGrant["role"]>("classroom");
  const [region, setRegion] = useState(profile.region || "");
  const [classroom, setClassroom] = useState(profile.classroom || "");
  const [seriesIds, setSeriesIds] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 區域窗口追加自己區的教室窗口權限，層級在自己管轄範圍內，直接加入不送申請
  const ownRegionGrant =
    role === 'classroom'
      ? profile.grants.find((g) => g.role === 'region' && g.region === region)
      : undefined;
  const canSelfGrant = !!ownRegionGrant && profile.grants.length <= 3;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      if (canSelfGrant && ownRegionGrant) {
        const exists = profile.grants.some(
          (g) => g.role === 'classroom' && g.region === region && g.classroom === classroom.trim()
        );
        if (exists) {
          setMsg(`你已經是「${region}／${classroom.trim()}」教室窗口了。`);
          return;
        }
        await addGrant(profile.account, {
          role: 'classroom',
          region,
          classroom: classroom.trim(),
          seriesIds: [],
          recordSeriesIds: ownRegionGrant.recordSeriesIds
            ? [...ownRegionGrant.recordSeriesIds]
            : undefined,
        });
        await onGranted();
        setMsg(`已加入「${region}／${classroom.trim()}」教室窗口權限，可在上方切換身分。`);
        return;
      }
      await submitExtraRequest(profile.account, profile.email, profile.name, {
        role,
        region: role === "series" ? "" : region,
        classroom: role === "classroom" ? classroom : "",
        seriesIds: role === "series" ? seriesIds : [],
        note,
      });
      setMsg("已送出申請，總管理員核准後生效。");
      setNote("");
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <div className="section-head">
        <h3>申請追加權限</h3>
        <button type="button" className="btn small" onClick={onClose}>
          關閉
        </button>
      </div>
      <div className="form-grid">
        <label className="field">
          <span>角色</span>
          <select className="select" value={role} onChange={(e) => setRole(e.target.value as AdminGrant["role"])}>
            <option value="classroom">教室窗口</option>
            <option value="region">區域窗口</option>
            <option value="series">系列管理員</option>
          </select>
        </label>
        {role !== "series" && (
          <label className="field">
            <span>區域</span>
            <select className="select" value={region} onChange={(e) => setRegion(e.target.value)}>
              <option value="">請選擇</option>
              {REGIONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </label>
        )}
        {role === "classroom" && (
          <label className="field">
            <span>教室</span>
            <ClassroomNameInput region={region} value={classroom} onChange={setClassroom} />
          </label>
        )}
        {role === "series" && (
          <div className="field span2">
            <span>系列</span>
            <div className="checkline span2">
              {series.map((s) => (
                <label key={s.seriesId} className="checkline">
                  <input
                    type="checkbox"
                    checked={seriesIds.includes(s.seriesId)}
                    onChange={() =>
                      setSeriesIds((prev) =>
                        prev.includes(s.seriesId) ? prev.filter((x) => x !== s.seriesId) : [...prev, s.seriesId]
                      )
                    }
                  />
                  <span>{s.name}</span>
                </label>
              ))}
            </div>
          </div>
        )}
        <label className="field span2">
          <span>說明</span>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例：我同時負責民雄教室" />
        </label>
      </div>
      {canSelfGrant && (
        <p className="hint">你是{region}區域窗口，自己區的教室窗口權限可直接加入，不需總管理員核准。</p>
      )}
      {err && <p className="form-error">{err}</p>}
      {msg && <p className="form-ok">{msg}</p>}
      <button className="btn primary" type="submit" disabled={busy}>
        {busy ? "處理中…" : canSelfGrant ? "直接加入權限" : "送出申請"}
      </button>
    </form>
  );
}
