import { getFunctions, httpsCallable } from 'firebase/functions';
import { signInWithCustomToken } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { app, auth, db } from './firebase';

/**
 * HQ（總部／指導法師）共用帳號。
 * 登入：輸入短碼 → Cloud Function hqLogin 驗證 → custom token 登入。
 * 前端不保存任何密碼或假信箱。
 */
const functions = getFunctions(app, 'asia-east1');

function call<TReq, TRes>(name: string) {
  return httpsCallable<TReq, TRes>(functions, name);
}

export async function hqLogin(code: string): Promise<string> {
  const res = await call<{ code: string }, { token: string; uid: string }>('hqLogin')({ code });
  await signInWithCustomToken(auth, res.data.token);
  return res.data.uid;
}

export async function setHqCode(code: string): Promise<void> {
  await call<{ code: string }, { ok: boolean }>('setHqCode')({ code });
}

export interface HqStatus {
  configured: boolean;
  ownerEmail: string;
  updatedAt: number;
  /** null＝HQ 帳號文件尚未建立（第一次 HQ 登入後才會出現） */
  enabled: boolean | null;
}

export async function getHqStatus(): Promise<HqStatus> {
  const res = await call<Record<string, never>, HqStatus>('getHqStatus')({});
  return res.data;
}

export async function recomputeStats(): Promise<{ students: number; courses: number; enrolled: number }> {
  const res = await call<Record<string, never>, { students: number; courses: number; enrolled: number }>(
    'recomputeStats'
  )({});
  return res.data;
}

/** 統計文件（rate 皆為百分比，保留一位小數） */
export interface StatsDoc {
  generatedAt: number;
  totals: { students: number; courses: number; enrolled: number; completed: number; inProgress: number; rate: number; minutes: number };
  bySeries: Record<string, { name: string; students: number; enrolled: number; completed: number; inProgress: number; rate: number }>;
  byCourse: Record<
    string,
    { title: string; seriesId: string; seriesName: string; enrolled: number; completed: number; inProgress: number; rate: number; minutes: number }
  >;
  byRegion: Record<
    string,
    {
      students: number;
      enrolled: number;
      completed: number;
      inProgress: number;
      rate: number;
      byCourse: Record<string, { enrolled: number; completed: number; inProgress: number; rate: number }>;
    }
  >;
}

export async function loadStats(): Promise<StatsDoc | null> {
  const snap = await getDoc(doc(db, 'stats', 'current'));
  return snap.exists() ? (snap.data() as StatsDoc) : null;
}
