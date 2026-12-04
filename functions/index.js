/**
 * 總部／指導法師（HQ）後端
 *
 * - hqLogin：以後台設定的短碼換取 custom token，登入共用 HQ 帳號（uid = hq-viewer）
 * - setHqCode：僅總管理員可更換短碼；短碼只存 salt + scrypt 雜湊，不存明文
 * - getHqStatus：總管理員查看目前短碼的建立者與狀態
 * - computeStats / scheduledStats / recomputeStats：統計寫入 stats/current（HQ 只讀）
 *
 * 所有函式以 Admin SDK 執行，不受 Firestore 規則限制；權限檢查在函式內自行處理。
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { setGlobalOptions } from 'firebase-functions/v2';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';

initializeApp();
setGlobalOptions({ region: 'asia-east1', maxInstances: 5 });

const db = getFirestore();
const HQ_UID = 'hq-viewer';
const HQ_DISPLAY = 'HQ（總部／指導法師）';
const CODE_RE = /^[A-Za-z0-9]{4,20}$/;
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;

const hashCode = (code, salt) => scryptSync(code, salt, 32).toString('hex');

/** 呼叫者必須是已啟用的總管理員 */
async function requireSuper(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', '請先登入');
  const a = (await db.doc(`admins/${request.auth.uid}`).get()).data();
  if (!a || a.enabled === false || a.pending === true || a.superAdmin !== true) {
    throw new HttpsError('permission-denied', '只有總管理員可以執行此操作');
  }
  return { uid: request.auth.uid, email: a.email ?? request.auth.token.email ?? '' };
}

async function audit(entry) {
  await db.collection('auditLogs').add({ at: Date.now(), iso: new Date().toISOString(), ...entry });
}

/* ---------------- HQ 登入 ---------------- */

export const hqLogin = onCall(async (request) => {
  const code = typeof request.data?.code === 'string' ? request.data.code.trim() : '';
  if (!CODE_RE.test(code)) throw new HttpsError('invalid-argument', '短碼格式不正確');

  // 以 IP 雜湊做限流（不儲存原始 IP）
  const ip = request.rawRequest?.ip ?? 'unknown';
  const ipHash = createHash('sha256').update(ip).digest('hex');
  const rateRef = db.collection('hqRateLimit').doc(ipHash);
  const now = Date.now();

  const rate = (await rateRef.get()).data();
  if (rate && rate.count >= MAX_FAILS && now - rate.windowStart < WINDOW_MS) {
    throw new HttpsError('resource-exhausted', '嘗試次數過多，請 15 分鐘後再試');
  }

  const secret = (await db.doc('secrets/hqCode').get()).data();
  if (!secret) throw new HttpsError('failed-precondition', '尚未設定 HQ 短碼');

  const given = Buffer.from(hashCode(code, secret.salt), 'hex');
  const expected = Buffer.from(secret.hash, 'hex');
  const ok = given.length === expected.length && timingSafeEqual(given, expected);

  if (!ok) {
    await db.runTransaction(async (tx) => {
      const cur = (await tx.get(rateRef)).data();
      const fresh = !cur || now - cur.windowStart >= WINDOW_MS;
      tx.set(rateRef, {
        count: fresh ? 1 : cur.count + 1,
        windowStart: fresh ? now : cur.windowStart,
      });
    });
    await audit({
      actorUid: 'anonymous',
      actorEmail: '',
      action: 'admin.login',
      target: 'hq',
      owner: secret.ownerEmail ?? '',
      detail: { result: 'fail', ipHash },
    });
    throw new HttpsError('permission-denied', '短碼不正確');
  }

  await rateRef.delete().catch(() => undefined);

  // HQ 帳號文件：若總管理員已停用，就不允許登入
  const adminRef = db.doc(`admins/${HQ_UID}`);
  const existing = (await adminRef.get()).data();
  if (existing && existing.enabled === false) {
    throw new HttpsError('permission-denied', 'HQ 帳號已停用');
  }
  await adminRef.set(
    {
      account: HQ_UID,
      name: HQ_DISPLAY,
      email: '',
      superAdmin: false,
      hq: true,
      owner: secret.ownerEmail ?? '',
      grants: [],
      managedRegions: [],
      classroomScopes: [],
      enabled: true,
      pending: false,
      ...(existing ? {} : { createdAt: now }),
    },
    { merge: true }
  );

  await audit({
    actorUid: HQ_UID,
    actorEmail: HQ_DISPLAY,
    action: 'admin.login',
    target: 'hq',
    owner: secret.ownerEmail ?? '',
    detail: { result: 'ok' },
  });

  const token = await getAuth().createCustomToken(HQ_UID);
  return { token, uid: HQ_UID };
});

/* ---------------- 短碼管理（僅總管理員） ---------------- */

export const setHqCode = onCall(async (request) => {
  const me = await requireSuper(request);
  const code = typeof request.data?.code === 'string' ? request.data.code.trim() : '';
  if (!CODE_RE.test(code)) throw new HttpsError('invalid-argument', '短碼需為 4–20 碼英數字');

  const salt = randomBytes(16).toString('hex');
  await db.doc('secrets/hqCode').set({
    salt,
    hash: hashCode(code, salt),
    ownerUid: me.uid,
    ownerEmail: me.email,
    updatedAt: Date.now(),
  });
  // 紀錄只寫「已更換」，不記錄短碼本身
  await audit({
    actorUid: me.uid,
    actorEmail: me.email,
    action: 'settings.update',
    target: 'hq-code',
    owner: me.email,
    detail: { changed: true },
  });
  return { ok: true, ownerEmail: me.email };
});

export const getHqStatus = onCall(async (request) => {
  await requireSuper(request);
  const secret = (await db.doc('secrets/hqCode').get()).data();
  const admin = (await db.doc(`admins/${HQ_UID}`).get()).data();
  return {
    configured: !!secret,
    ownerEmail: secret?.ownerEmail ?? '',
    updatedAt: secret?.updatedAt ?? 0,
    enabled: admin ? admin.enabled !== false : null,
  };
});

/* ---------------- 統計 ---------------- */

const pct = (done, base) => (base > 0 ? Math.round((done / base) * 1000) / 10 : 0);

async function computeStats() {
  const [coursesSnap, seriesSnap, regionRefs, progressSnap] = await Promise.all([
    db.collection('courses').get(),
    db.collection('series').get(),
    db.collection('rosterPublic').listDocuments(),
    db.collectionGroup('progress').get(),
  ]);

  const seriesName = Object.fromEntries(seriesSnap.docs.map((d) => [d.id, d.data().name ?? d.id]));

  // 只統計已上架課程
  const courses = {};
  for (const d of coursesSnap.docs) {
    const c = d.data();
    if (c.isPublished !== true) continue;
    courses[d.id] = {
      title: c.title ?? d.id,
      seriesId: c.seriesId ?? '',
      segCount: Array.isArray(c.segments) ? c.segments.length : 0,
    };
  }

  // 名單來源：rosterPublic（不含電話）
  const students = [];
  const regionStats = await Promise.all(
    regionRefs.map(async (r) => ({ region: r.id, docs: (await r.collection('students').get()).docs }))
  );
  for (const { region, docs } of regionStats) {
    for (const d of docs) {
      const s = d.data();
      students.push({
        key: `${region}/${d.id}`,
        region,
        studentId: d.id,
        seriesIds: Array.isArray(s.seriesIds) ? s.seriesIds : [],
      });
    }
  }

  // 進度：regions/{r}/students/{sid}/progress/{cid}
  const progress = new Map();
  for (const d of progressSnap.docs) {
    const parts = d.ref.path.split('/');
    if (parts[0] !== 'regions' || parts.length !== 6) continue;
    progress.set(`${parts[1]}/${parts[3]}/${parts[5]}`, d.data());
  }

  const bySeries = {};
  const byCourse = {};
  const byRegion = {};
  for (const id of Object.keys(courses)) {
    byCourse[id] = { title: courses[id].title, seriesId: courses[id].seriesId, seriesName: seriesName[courses[id].seriesId] ?? '', enrolled: 0, completed: 0, inProgress: 0, minutes: 0 };
  }
  const totals = { students: students.length, enrolled: 0, completed: 0, inProgress: 0, minutes: 0 };

  for (const st of students) {
    byRegion[st.region] ??= { students: 0, enrolled: 0, completed: 0, inProgress: 0, byCourse: {} };
    byRegion[st.region].students += 1;
    for (const sid of st.seriesIds) {
      bySeries[sid] ??= { name: seriesName[sid] ?? sid, students: 0, enrolled: 0, completed: 0, inProgress: 0 };
      bySeries[sid].students += 1;
    }

    for (const [cid, c] of Object.entries(courses)) {
      if (!c.seriesId || !st.seriesIds.includes(c.seriesId)) continue;
      const p = progress.get(`${st.region}/${st.studentId}/${cid}`);
      const passed = Array.isArray(p?.passed) ? p.passed.length : 0;
      const done = c.segCount > 0 && passed >= c.segCount;
      const started = passed > 0 && !done;
      const minutes = (p?.watchedSec ?? 0) / 60;

      const bc = byCourse[cid];
      bc.enrolled += 1;
      bc.minutes += minutes;
      if (done) bc.completed += 1;
      else if (started) bc.inProgress += 1;

      const bs = (bySeries[c.seriesId] ??= { name: seriesName[c.seriesId] ?? c.seriesId, students: 0, enrolled: 0, completed: 0, inProgress: 0 });
      bs.enrolled += 1;
      if (done) bs.completed += 1;
      else if (started) bs.inProgress += 1;

      const br = byRegion[st.region];
      br.enrolled += 1;
      br.byCourse[cid] ??= { enrolled: 0, completed: 0, inProgress: 0 };
      br.byCourse[cid].enrolled += 1;
      if (done) {
        br.completed += 1;
        br.byCourse[cid].completed += 1;
      } else if (started) {
        br.inProgress += 1;
        br.byCourse[cid].inProgress += 1;
      }

      totals.enrolled += 1;
      totals.minutes += minutes;
      if (done) totals.completed += 1;
      else if (started) totals.inProgress += 1;
    }
  }

  // 補上比率與四捨五入
  const rateRow = (row) => ({ ...row, rate: pct(row.completed, row.enrolled) });
  for (const k of Object.keys(bySeries)) bySeries[k] = { ...rateRow(bySeries[k]) };
  for (const k of Object.keys(byCourse)) byCourse[k] = { ...rateRow(byCourse[k]), minutes: Math.round(byCourse[k].minutes) };
  for (const k of Object.keys(byRegion)) {
    const r = byRegion[k];
    for (const cid of Object.keys(r.byCourse)) r.byCourse[cid] = rateRow(r.byCourse[cid]);
    byRegion[k] = { ...rateRow(r), byCourse: r.byCourse };
  }
  const totalRow = { ...rateRow(totals), minutes: Math.round(totals.minutes), courses: Object.keys(courses).length };

  const doc = {
    generatedAt: Date.now(),
    totals: totalRow,
    bySeries,
    byCourse,
    byRegion,
  };
  await db.doc('stats/current').set(doc);
  return { students: students.length, courses: Object.keys(courses).length, enrolled: totals.enrolled };
}

export const recomputeStats = onCall({ timeoutSeconds: 300, memory: '512MiB' }, async (request) => {
  const me = await requireSuper(request);
  const result = await computeStats();
  await audit({
    actorUid: me.uid,
    actorEmail: me.email,
    action: 'settings.update',
    target: 'stats',
    owner: me.email,
    detail: { recompute: true, ...result },
  });
  return result;
});

export const scheduledStats = onSchedule(
  { schedule: 'every 60 minutes', timeZone: 'Asia/Taipei', timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    await computeStats();
  }
);
