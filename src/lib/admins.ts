import { deleteApp, initializeApp } from 'firebase/app';
import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { auth, db, firebaseConfig } from './firebase';
import { isRegionName } from './regions';
import { logEvent } from './audit';
import type { AdminGrant, AdminProfile, AdminRequest } from '../types';

/**
 * 管理員：Firebase Auth（email + password）+ admins/{uid} 存放角色與範圍。
 * 規則以 request.auth.uid 判斷管理權限，因此「改資料」在伺服器端就被擋住。
 */
const adminRef = (uid: string) => doc(db, 'admins', uid);

const rid = () => Math.random().toString(36).slice(2, 8);

/** 由 grants 推導給規則用的索引 */
const scopesOf = (grants: AdminGrant[] | Omit<AdminGrant, 'id'>[]) => {
  const recordGrants = grants.filter((g) => g.role === 'region' || g.role === 'classroom');
  const regionGrants = grants.filter((g) => g.role === 'region');
  return {
    // 只算區域窗口權限：教室窗口靠 classroomScopes，不能把教室所在區域當成可管理區域
    managedRegions: [...new Set(regionGrants.map((g) => g.region).filter(Boolean))],
    classroomScopes: grants
      .filter((g) => g.role === 'classroom' && g.classroom)
      .map((g) => g.region + '/' + g.classroom),
    // 教室窗口所在區域（規則用：匯入名單時檔案教室為主，不以保護別班為前提擋寫入）
    classroomRegions: [
      ...new Set(grants.filter((g) => g.role === 'classroom').map((g) => g.region).filter(Boolean)),
    ],
    // 學習記錄系列上限（規則用）：任一區域／教室權限未設定＝全部（null）；
    // 全部都指定時取聯集，區域窗口建立／編輯教室窗口不得超出此範圍。
    recordSeriesIds:
      recordGrants.length === 0 || recordGrants.some((g) => g.recordSeriesIds === undefined)
        ? null
        : [...new Set(recordGrants.flatMap((g) => g.recordSeriesIds ?? []))],
    // 區域窗口身分的記錄上限（規則用）：只看區域權限，不被同帳號的教室權限放寬
    regionRecordSeriesIds:
      regionGrants.length === 0 || regionGrants.some((g) => g.recordSeriesIds === undefined)
        ? null
        : [...new Set(regionGrants.flatMap((g) => g.recordSeriesIds ?? []))],
  };
};

/** 寫入 Firestore 前清掉 undefined 與不屬於該角色的欄位 */
function cleanGrant<T extends Omit<AdminGrant, 'id'>>(grant: T): T {
  const out = { ...grant, region: grant.region.trim(), classroom: grant.classroom.trim() };
  if (out.role === 'series') delete out.recordSeriesIds;
  if (out.recordSeriesIds === undefined) delete out.recordSeriesIds;
  return out;
}

export function applyActive(profile: AdminProfile, activeGrantId: string | null): AdminProfile {
  if (profile.hq) {
    return { ...profile, role: 'hq', region: '', classroom: '', seriesIds: [], recordSeriesIds: undefined };
  }
  if (profile.superAdmin && (activeGrantId === '__super' || !profile.grants.length)) {
    return { ...profile, role: 'super', region: '', classroom: '', seriesIds: [], recordSeriesIds: undefined };
  }
  const grant =
    profile.grants.find((g) => g.id === activeGrantId) ?? profile.grants[0] ?? null;
  if (!grant) {
    return {
      ...profile,
      role: profile.superAdmin ? 'super' : 'classroom',
      region: '',
      classroom: '',
      seriesIds: [],
      recordSeriesIds: undefined,
    };
  }
  return {
    ...profile,
    role: grant.role,
    region: grant.region,
    classroom: grant.classroom,
    seriesIds: grant.seriesIds,
    recordSeriesIds: grant.role === 'series' ? undefined : grant.recordSeriesIds,
  };
}

export function normalizeProfile(raw: Record<string, unknown>, activeGrantId: string | null = null): AdminProfile {
  const legacyRole = raw.role as string | undefined;
  const superAdmin = raw.superAdmin === true || legacyRole === 'super' || legacyRole === 'course';

  let grants: AdminGrant[] = Array.isArray(raw.grants)
    ? (raw.grants as AdminGrant[]).map((g, i) => ({ ...g, id: g.id ?? `grant-${i}` }))
    : [];

  if (grants.length === 0 && legacyRole && legacyRole !== 'super' && legacyRole !== 'course') {
    grants = [
      {
        id: 'legacy',
        role: legacyRole as AdminGrant['role'],
        region: (raw.region as string) ?? '',
        classroom: (raw.classroom as string) ?? '',
        seriesIds: Array.isArray(raw.seriesIds) ? (raw.seriesIds as string[]) : [],
      },
    ];
  }

  const classroomScopes = Array.isArray(raw.classroomScopes)
    ? (raw.classroomScopes as string[])
    : grants.filter((g) => g.role === 'classroom' && g.classroom).map((g) => g.region + '/' + g.classroom);

  const managedRegions = Array.isArray(raw.managedRegions)
    ? (raw.managedRegions as string[])
    : [...new Set(grants.filter((g) => g.role === 'region').map((g) => g.region).filter(Boolean))];

  const base: AdminProfile = {
    account: (raw.account as string) ?? '',
    email: (raw.email as string) ?? '',
    name: (raw.name as string) ?? '',
    enabled: raw.enabled !== false,
    pending: raw.pending === true,
    request: (raw.request as AdminRequest | undefined) ?? undefined,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    managedRegions,
    classroomScopes,
    superAdmin,
    grants,
    role: 'super',
    region: '',
    classroom: '',
    seriesIds: [],
    hq: raw.hq === true,
    owner: (raw.owner as string) ?? '',
  };
  return applyActive(base, activeGrantId);
}

export async function loadProfile(uid: string): Promise<AdminProfile | null> {
  const snap = await getDoc(adminRef(uid));
  if (!snap.exists()) return null;
  return normalizeProfile({ ...(snap.data() as Record<string, unknown>), account: uid });
}

export function watchAuth(cb: (uid: string | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => cb(user?.uid ?? null));
}

/** 即時監聽自己的管理員文件：權限／啟停／待核准狀態變化立刻反映到畫面 */
export function watchProfile(
  uid: string,
  cb: (profile: AdminProfile | null) => void,
  onError?: () => void
): () => void {
  return onSnapshot(
    adminRef(uid),
    (snap) => {
      if (!snap.exists()) {
        cb(null);
        return;
      }
      cb(normalizeProfile({ ...(snap.data() as Record<string, unknown>), account: uid }));
    },
    () => onError?.()
  );
}

export async function loginAdmin(email: string, pass: string): Promise<AdminProfile> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), pass);
  const profile = await loadProfile(cred.user.uid);
  if (!profile) {
    await signOut(auth);
    throw new Error('這個帳號還沒有設定權限，請聯絡總管理員。');
  }
  if (profile.pending) {
    // 待核准帳號 enabled=false 是正常狀態，交給等待核准畫面顯示
    return profile;
  }
  if (profile.enabled === false) {
    await signOut(auth);
    throw new Error('這個帳號已被停用。');
  }
  logEvent({ action: 'admin.login', target: profile.email });
  return profile;
}

export async function logoutAdmin(): Promise<void> {
  await signOut(auth);
}

/** 第一次使用：建立最高權限帳號，並放下 bootstrap 標記 */
export async function bootstrapAdmin(email: string, pass: string, name: string): Promise<AdminProfile> {
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), pass);
  const uid = cred.user.uid;
  await setDoc(adminRef(uid), {
    account: uid,
    email: email.trim(),
    name: name.trim() || '系統管理員',
    superAdmin: true,
    grants: [],
    managedRegions: [],
    classroomScopes: [],
    enabled: true,
    createdAt: Date.now(),
  });
  await setDoc(doc(db, 'config', 'admin_root'), { createdAt: Date.now() }).catch(() => undefined);
  return normalizeProfile({
    account: uid,
    email: email.trim(),
    name: name.trim() || '系統管理員',
    superAdmin: true,
    grants: [],
    enabled: true,
  });
}

/** 用第二個 App 建立帳號，避免把目前登入者擠掉 */
async function createAuthAccount(
  email: string,
  pass: string
): Promise<{ uid: string; finish: (ok: boolean) => Promise<void> }> {
  const secondary = initializeApp(firebaseConfig, `creator-${Math.random().toString(36).slice(2, 9)}`);
  const secondaryAuth = getAuth(secondary);
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email.trim(), pass);
    const uid = cred.user.uid;
    return {
      uid,
      // 權限文件寫入失敗時刪掉剛建的登入帳號，避免 email 被占用又查不到人
      finish: async (ok: boolean) => {
        try {
          if (!ok) await cred.user.delete().catch(() => undefined);
          else await signOut(secondaryAuth).catch(() => undefined);
        } finally {
          await deleteApp(secondary).catch(() => undefined);
        }
      },
    };
  } catch (err) {
    await deleteApp(secondary).catch(() => undefined);
    throw err;
  }
}

export interface NewAdminInput {
  email: string;
  pass: string;
  name: string;
  superAdmin: boolean;
  grants: Omit<AdminGrant, 'id'>[];
}

function validateGrant(grant: Omit<AdminGrant, 'id'>): void {
  if (grant.role === 'series' && grant.seriesIds.length === 0) {
    throw new Error('系列管理員至少要指定一個系列。');
  }
  if ((grant.role === 'region' || grant.role === 'classroom') && !isRegionName(grant.region)) {
    throw new Error('請指定一個有效區域。');
  }
  if (grant.role === 'classroom' && !grant.classroom.trim()) {
    throw new Error('教室窗口必須指定教室。');
  }
  if (
    (grant.role === 'region' || grant.role === 'classroom') &&
    grant.recordSeriesIds !== undefined &&
    grant.recordSeriesIds.length === 0
  ) {
    throw new Error('請至少勾選一個可查看學習記錄的系列，或改選「全部系列」。');
  }
}

export async function createAdmin(input: NewAdminInput): Promise<string> {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    throw new Error('請填有效的電子郵件。');
  }
  if (input.pass.length < 6) throw new Error('密碼至少 6 個字元。');
  if (!input.superAdmin && input.grants.length === 0) throw new Error('至少要給一個權限。');
  for (const g of input.grants) validateGrant(g);

  const { uid, finish } = await createAuthAccount(input.email, input.pass);
  try {
    await setDoc(adminRef(uid), {
      account: uid,
      email: input.email.trim(),
      name: input.name.trim() || input.email.trim(),
      superAdmin: input.superAdmin,
      grants: input.grants.map((g) => ({ ...cleanGrant(g), id: rid() })),
      ...scopesOf(input.grants),
      enabled: true,
      createdAt: Date.now(),
    });
  } catch (err) {
    await finish(false);
    throw err;
  }
  await finish(true);
  logEvent({
    action: 'admin.create',
    target: input.email.trim(),
    detail: { superAdmin: input.superAdmin, grants: input.grants.length },
  });
  return uid;
}

/** 自助註冊：建立帳號並留下待核准的申請 */
export async function registerAdmin(
  email: string,
  pass: string,
  name: string,
  request: AdminRequest
): Promise<AdminProfile> {
  if (pass.length < 6) throw new Error('密碼至少 6 個字元。');
  // 先驗證申請內容再建帳號，避免留下無法核准的待審帳號
  validateGrant({
    role: request.role,
    region: request.role === 'series' ? '' : request.region.trim(),
    classroom: request.role === 'classroom' ? request.classroom.trim() : '',
    seriesIds: request.role === 'series' ? request.seriesIds : [],
  });
  let uid: string;
  try {
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), pass);
    uid = cred.user.uid;
  } catch (err) {
    // 申請被拒絕或帳號被移除時只刪權限文件，登入帳號還在，
    // 重新申請會撞到 email 已存在：用填寫的密碼登入驗證，
    // 通過且確實沒有權限文件時，補回待核准申請。
    if ((err as { code?: string }).code !== 'auth/email-already-in-use') throw err;
    let cred;
    try {
      cred = await signInWithEmailAndPassword(auth, email.trim(), pass);
    } catch {
      throw new Error(
        '這個電子郵件已註冊過。請用第一次申請時設定的密碼重新申請；忘記密碼請聯絡總管理員協助重設。'
      );
    }
    uid = cred.user.uid;
    const existing = await loadProfile(uid).catch(() => null);
    if (existing) {
      await signOut(auth).catch(() => undefined);
      throw new Error(
        existing.pending
          ? '這個電子郵件已有待核准的申請，請等候核准，不要重複申請。'
          : '這個電子郵件已有管理帳號，請直接登入。'
      );
    }
  }
  const docData = {
    account: uid,
    email: email.trim(),
    name: name.trim() || email.trim(),
    superAdmin: false,
    grants: [],
    managedRegions: [],
    classroomScopes: [],
    enabled: false,
    pending: true,
    request: { ...request, region: request.region.trim(), classroom: request.classroom.trim() },
    createdAt: Date.now(),
  };
  try {
    await setDoc(adminRef(uid), docData);
  } catch (err) {
    await signOut(auth).catch(() => undefined);
    throw err;
  }
  return normalizeProfile(docData);
}

/** 核准：把申請的範圍變成實際權限 */
export async function approveAdmin(
  account: string,
  /** 核准區域／教室窗口時設定的學習記錄系列範圍；undefined＝全部系列 */
  recordSeriesIds?: string[]
): Promise<void> {
  const snap = await getDoc(adminRef(account));
  if (!snap.exists()) throw new Error('查不到這個帳號。');
  const profile = normalizeProfile({ ...(snap.data() as Record<string, unknown>), account });
  const req = profile.request;
  if (!req) throw new Error('這筆申請沒有填寫權限範圍。');

  const grant: AdminGrant = cleanGrant({
    id: rid(),
    role: req.role,
    region: req.role === 'series' ? '' : req.region,
    classroom: req.role === 'classroom' ? req.classroom : '',
    seriesIds: req.role === 'series' ? req.seriesIds : [],
    recordSeriesIds: req.role === 'series' ? undefined : recordSeriesIds,
  });
  validateGrant(grant);

  await updateDoc(adminRef(account), {
    grants: [grant],
    ...scopesOf([grant]),
    enabled: true,
    pending: false,
    approvedAt: Date.now(),
  });
  logEvent({ action: 'admin.approve', target: profile.email, detail: { role: grant.role, region: grant.region } });
}

export async function rejectAdmin(account: string): Promise<void> {
  await deleteDoc(adminRef(account));
  logEvent({ action: 'admin.reject', target: account });
}

export async function listPendingAdmins(): Promise<AdminProfile[]> {
  const all = await listAdmins();
  return all
    .filter((a) => a.pending === true)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export async function listAdmins(): Promise<AdminProfile[]> {
  const snap = await getDocs(collection(db, 'admins'));
  return snap.docs
    .map((d) => normalizeProfile({ ...(d.data() as Record<string, unknown>), account: d.id }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

const sameGrant = (
  a: Omit<AdminGrant, 'id'>,
  b: Omit<AdminGrant, 'id'>
): boolean =>
  a.role === b.role &&
  a.region.trim() === b.region.trim() &&
  a.classroom.trim() === b.classroom.trim() &&
  (a.role !== 'series' ||
    (a.seriesIds.length === b.seriesIds.length &&
      a.seriesIds.every((id) => b.seriesIds.includes(id))));

/** 加入權限；已有相同權限時不重複加入，回傳 false */
export async function addGrant(
  account: string,
  grant: Omit<AdminGrant, 'id'>
): Promise<boolean> {
  validateGrant(grant);
  const cleaned = cleanGrant(grant);
  // 用 transaction 讀-改-寫，避免兩人同時追加權限時互相覆蓋
  const result = await runTransaction(db, async (tx) => {
    const snap = await tx.get(adminRef(account));
    if (!snap.exists()) throw new Error('查不到這個帳號。');
    const profile = normalizeProfile({ ...(snap.data() as Record<string, unknown>), account });
    if (profile.grants.some((g) => sameGrant(g, grant))) {
      return { added: false, email: profile.email };
    }
    tx.update(adminRef(account), {
      grants: [...profile.grants, { ...cleaned, id: rid() }],
      ...scopesOf([...profile.grants, cleaned]),
      updatedAt: Date.now(),
    });
    return { added: true, email: profile.email };
  });
  if (result.added) {
    logEvent({ action: 'admin.grant_add', target: result.email, detail: { role: grant.role, region: grant.region, classroom: grant.classroom } });
  }
  return result.added;
}

/** 編輯既有權限（總管理員可改全部；區域窗口只能改自己區教室窗口的記錄系列範圍，規則把關） */
export async function updateGrant(
  account: string,
  grantId: string,
  grant: Omit<AdminGrant, 'id'>
): Promise<void> {
  validateGrant(grant);
  const snap = await getDoc(adminRef(account));
  if (!snap.exists()) throw new Error('查不到這個帳號。');
  const profile = normalizeProfile({ ...(snap.data() as Record<string, unknown>), account });
  if (!profile.grants.some((g) => g.id === grantId)) throw new Error('找不到這個權限。');
  const grants = profile.grants.map((g) =>
    g.id === grantId ? { ...cleanGrant(grant), id: grantId } : g
  );
  await updateDoc(adminRef(account), {
    grants,
    ...scopesOf(grants),
    updatedAt: Date.now(),
  });
  logEvent({
    action: 'admin.grant_update',
    target: profile.email,
    detail: { role: grant.role, region: grant.region, classroom: grant.classroom },
  });
}

export async function removeGrant(account: string, grantId: string): Promise<void> {
  const snap = await getDoc(adminRef(account));
  if (!snap.exists()) throw new Error('查不到這個帳號。');
  const profile = normalizeProfile({ ...(snap.data() as Record<string, unknown>), account });
  const grants = profile.grants.filter((g) => g.id !== grantId);
  if (grants.length === 0 && !profile.superAdmin) {
    throw new Error('至少要保留一個權限；不用了就停用帳號。');
  }
  await updateDoc(adminRef(account), {
    grants,
    ...scopesOf(grants),
    updatedAt: Date.now(),
  });
  logEvent({ action: 'admin.grant_remove', target: profile.email, detail: { grantId } });
}

export async function setAdminEnabled(account: string, enabled: boolean): Promise<void> {
  await updateDoc(adminRef(account), { enabled });
  logEvent({ action: enabled ? 'admin.enable' : 'admin.disable', target: account });
}

/** 重設他人密碼：寄送 Firebase 的密碼重設信 */
export async function sendResetEmail(email: string): Promise<void> {
  if (!email) throw new Error('這個帳號沒有電子郵件。');
  await sendPasswordResetEmail(auth, email);
  logEvent({ action: 'admin.reset_password', target: email });
}

export async function removeAdmin(account: string): Promise<void> {
  await deleteDoc(adminRef(account));
  logEvent({ action: 'admin.remove', target: account });
}

/* ---------------- 追加權限申請 ---------------- */

export interface ExtraRequest extends Omit<AdminGrant, 'id'> {
  id: string;
  note: string;
  at: number;
}

export interface ExtraRequestDoc {
  uid: string;
  email: string;
  name: string;
  items: ExtraRequest[];
}

const reqRef = (uid: string) => doc(db, 'adminRequests', uid);

export async function submitExtraRequest(
  uid: string,
  email: string,
  name: string,
  req: Omit<AdminGrant, 'id'> & { note: string }
): Promise<void> {
  validateGrant(req);
  const item: ExtraRequest = { ...cleanGrant(req), id: rid(), at: Date.now() };
  // 用 transaction 讀-改-寫，避免同時送出申請時互相覆蓋
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(reqRef(uid));
    const existing = (snap.data() as { items?: ExtraRequest[] } | undefined)?.items ?? [];
    if (existing.some((i) => sameGrant(i, req))) {
      throw new Error('你已經送出過相同的權限申請，請等候核准。');
    }
    tx.set(reqRef(uid), { uid, email, name, items: [...existing, item] }, { merge: true });
  });
}

export async function listExtraRequests(): Promise<ExtraRequestDoc[]> {
  const snap = await getDocs(collection(db, 'adminRequests'));
  return snap.docs
    .map((d) => ({ uid: d.id, ...(d.data() as Omit<ExtraRequestDoc, 'uid'>) }))
    .filter((d) => Array.isArray(d.items) && d.items.length > 0);
}

export async function approveExtraRequest(
  uid: string,
  itemId: string,
  recordSeriesIds?: string[]
): Promise<boolean> {
  const snap = await getDoc(reqRef(uid));
  const items = (snap.data() as { items?: ExtraRequest[] } | undefined)?.items ?? [];
  const item = items.find((i) => i.id === itemId);
  if (!item) throw new Error('找不到這筆申請。');
  const added = await addGrant(uid, {
    role: item.role,
    region: item.region,
    classroom: item.classroom,
    seriesIds: item.seriesIds,
    recordSeriesIds: item.role === 'series' ? undefined : recordSeriesIds,
  });
  await setDoc(reqRef(uid), { items: items.filter((i) => i.id !== itemId) }, { merge: true });
  return added;
}

export async function rejectExtraRequest(uid: string, itemId: string): Promise<void> {
  const snap = await getDoc(reqRef(uid));
  const items = (snap.data() as { items?: ExtraRequest[] } | undefined)?.items ?? [];
  await setDoc(reqRef(uid), { items: items.filter((i) => i.id !== itemId) }, { merge: true });
}

export async function changeMyPassword(oldPass: string, newPass: string): Promise<void> {
  const user = auth.currentUser;
  if (!user?.email) throw new Error('尚未登入。');
  if (newPass.length < 6) throw new Error('新密碼至少 6 個字元。');
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, oldPass));
  await updatePassword(user, newPass);
  logEvent({ action: 'admin.password_change', target: user.email });
}

export function roleLabel(p: AdminProfile): string {
  switch (p.role) {
    case 'hq':
      return 'HQ（總部／指導法師）';
    case 'super':
      return '總管理員';
    case 'series':
      return '系列管理員';
    case 'region':
      return `區域窗口（${p.region}）`;
    case 'classroom':
      return `教室窗口（${p.region}／${p.classroom}）`;
    default:
      return '';
  }
}

export function authMessage(code: string): string {
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return '電子郵件或密碼不正確。';
    case 'auth/email-already-in-use':
      return '這個電子郵件已經有人使用。';
    case 'auth/weak-password':
      return '密碼至少 6 個字元。';
    case 'auth/invalid-email':
      return '電子郵件格式不正確。';
    case 'auth/too-many-requests':
      return '嘗試次數過多，請稍後再試。';
    case 'auth/operation-not-allowed':
      return '尚未啟用「電子郵件/密碼」登入方式，請先到 Firebase Console 開啟。';
    case 'auth/requires-recent-login':
      return '請重新登入後再改密碼。';
    default:
      return '操作失敗（' + code + '）。';
  }
}
