import {
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import type { Student } from '../types';

/* ---------------- 識別碼 ---------------- */

export function normalizeCode(input: string): string {
  return (input ?? '').trim().toUpperCase().replace(/\s/g, '');
}

export function isValidCode(code: string): boolean {
  return /^[A-Z0-9]{4,20}$/.test(code);
}

export function normalizePhone(input: string): string {
  const keys = phoneCandidates(input);
  const local = keys.find((k) => /^0\d{8,9}$/.test(k));
  return local ?? keys[0] ?? '';
}

export function isValidPhone(key: string): boolean {
  return /^0\d{8,9}$/.test(key) || /^\d{8,15}$/.test(key);
}

/**
 * 手機的查詢候選鍵：台灣號碼同時產生「0 開頭」與「886 開頭」兩種，
 * 國外號碼保留國碼數字。匯入時全部建索引，登入時逐一嘗試。
 */
export function phoneCandidates(input: string): string[] {
  const d = (input ?? '').replace(/[^\d]/g, '');
  if (!d) return [];
  const out = new Set<string>();
  if (d.startsWith('886') && d.length > 3) {
    out.add('0' + d.slice(3));
    out.add(d);
  } else if (d.startsWith('0')) {
    out.add(d);
    out.add('886' + d.slice(1));
  } else {
    out.add(d);
  }
  return [...out];
}

/** 學員輸入的代碼或手機 → 查詢用的鍵（手機可能有多種寫法） */
export function lookupKeys(input: string): string[] {
  const t = (input ?? '').trim();
  if (!t) return [];
  if (/[A-Za-z]/.test(t)) return [normalizeCode(t)];
  return phoneCandidates(t);
}

export function toLookupKey(input: string): string {
  return lookupKeys(input)[0] ?? '';
}

/* ---------------- 讀寫 ---------------- */

const studentDoc = (region: string, studentId: string) =>
  doc(db, 'regions', region, 'students', studentId);

/** 公開投影：學員端（未登入）只能讀這份，不含電話與其他原始欄位 */
const publicDoc = (region: string, studentId: string) =>
  doc(db, 'rosterPublic', region, 'students', studentId);

const classroomKeyOf = (region: string, classroom: string) => region + '/' + classroom;

const publicPayload = (s: {
  studentId: string;
  name: string;
  region: string;
  classroom: string;
  assignedClassroom?: string;
  groupLarge: string;
  groupSmall: string;
  classSlot?: string;
  role: string;
}) => ({
  studentId: s.studentId,
  name: s.name,
  region: s.region,
  classroom: s.classroom,
  assignedClassroom: s.assignedClassroom ?? '',
  groupLarge: s.groupLarge,
  groupSmall: s.groupSmall,
  classSlot: s.classSlot ?? '',
  role: s.role,
});

/**
 * 登入索引放在 phones 集合（學員代碼與手機都放這裡）。
 * 沿用既有集合名稱，避免為了新增集合而重貼規則。
 */
const indexDoc = (key: string) => doc(db, 'phones', key);

interface IndexEntry {
  region: string;
  name: string;
  studentId: string;
}

/**
 * 索引文件格式：entries 為對應學員清單（一支電話可多人共用）；
 * 頂層 region/name/studentId 保留第一位，給舊版程式相容讀取。
 * 舊格式文件沒有 entries，以頂層欄位視為一位。
 */
function parseIndexEntries(data: Record<string, unknown> | undefined, fallbackId: string): IndexEntry[] {
  if (!data) return [];
  if (Array.isArray(data.entries)) {
    return (data.entries as IndexEntry[]).filter((e) => e && e.region && e.studentId);
  }
  const region = (data.region as string) ?? '';
  const studentId = (data.studentId as string) ?? fallbackId;
  return region && studentId ? [{ region, name: (data.name as string) ?? '', studentId }] : [];
}

async function writeIndexEntries(key: string, entries: IndexEntry[]): Promise<void> {
  if (entries.length === 0) {
    await deleteDoc(indexDoc(key)).catch(() => undefined);
    return;
  }
  const first = entries[0];
  await setDoc(indexDoc(key), {
    region: first.region,
    name: first.name,
    studentId: first.studentId,
    entries,
  });
}

/** 把學員加入某支電話的索引（同電話其他人不受影響） */
async function upsertPhoneIndex(key: string, entry: IndexEntry): Promise<void> {
  const snap = await getDoc(indexDoc(key)).catch(() => null);
  const entries = parseIndexEntries(snap?.data(), key).filter(
    (e) => !(e.region === entry.region && e.studentId === entry.studentId)
  );
  entries.push(entry);
  await writeIndexEntries(key, entries);
}

/** 把學員從某支電話的索引移除（同電話其他人保留） */
async function removeFromPhoneIndex(key: string, region: string, studentId: string): Promise<void> {
  const snap = await getDoc(indexDoc(key)).catch(() => null);
  if (!snap?.exists()) return;
  const entries = parseIndexEntries(snap.data(), key).filter(
    (e) => !(e.region === region && e.studentId === studentId)
  );
  await writeIndexEntries(key, entries);
}

/**
 * 用學員代碼或手機登入（手機接受帶不帶國碼）。
 * 電話多人共用時回傳多位，由登入畫面讓學員選自己。
 */
export async function findStudentsByLogin(input: string): Promise<Student[]> {
  const found = new Map<string, IndexEntry>();
  for (const key of lookupKeys(input)) {
    if (!key) continue;
    const idx = await getDoc(indexDoc(key));
    if (!idx.exists()) continue;
    for (const e of parseIndexEntries(idx.data(), key)) {
      found.set(`${e.region}/${e.studentId}`, e);
    }
  }
  const students: Student[] = [];
  for (const e of found.values()) {
    const snap = await getDoc(publicDoc(e.region, e.studentId));
    if (!snap.exists()) continue;
    students.push(
      normalizeStudent({ ...(snap.data() as Student), studentId: snap.id, region: e.region })
    );
  }
  return students.sort((a, b) => a.name.localeCompare(b.name) || a.studentId.localeCompare(b.studentId));
}

export async function findStudentByLogin(input: string): Promise<Student | null> {
  const list = await findStudentsByLogin(input);
  return list[0] ?? null;
}

function normalizeStudent(s: Student): Student {
  return {
    ...s,
    groupLarge: s.groupLarge ?? '',
    groupSmall: s.groupSmall ?? '',
    classSlot: s.classSlot ?? '',
    seriesIds: Array.isArray(s.seriesIds) ? s.seriesIds : [],
    extra: s.extra && typeof s.extra === 'object' ? s.extra : {},
  };
}

/**
 * 學員的所屬教室：以 assignedClassroom 為準；
 * 舊資料沒有此欄位時，暫以先前的加入來源判讀（母班行政組織不算）。
 */
export function assignedClassroomOf(student: Student): string {
  return student.assignedClassroom ?? student.addedByClassroom ?? '';
}

/** 教室窗口可見的學員：所屬教室與窗口教室相同 */
export function isVisibleToClassroom(student: Student, classroom: string): boolean {
  return assignedClassroomOf(student) === classroom;
}

export async function listStudentsInRegion(region: string, classroom?: string): Promise<Student[]> {
  const base = collection(db, 'regions', region, 'students');
  if (!classroom) {
    const snap = await getDocs(base);
    return snap.docs
      .map((d) => normalizeStudent({ ...(d.data() as Student), studentId: d.id, region }))
      .sort((a, b) => a.studentId.localeCompare(b.studentId));
  }
  const key = classroomKeyOf(region, classroom);
  const [byAssigned, byAddedBy] = await Promise.all([
    getDocs(query(base, where('assignedClassroomKey', '==', key))),
    // 舊資料過渡：先前以加入來源記錄的學員
    getDocs(query(base, where('addedByClassroomKey', '==', key))),
  ]);
  const byId = new Map<string, Student>();
  for (const snap of [byAssigned, byAddedBy]) {
    for (const d of snap.docs) {
      byId.set(d.id, normalizeStudent({ ...(d.data() as Student), studentId: d.id, region }));
    }
  }
  return [...byId.values()].sort((a, b) => a.studentId.localeCompare(b.studentId));
}

/** 某區域既有名單出現過的母班行政組織（建立教室窗口時對應選擇用） */
export async function listClassroomNames(region: string): Promise<string[]> {
  if (!region) return [];
  const students = await listPublicStudentsInRegion(region);
  return [
    ...new Set(students.map((s) => s.assignedClassroom ?? '').filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b));
}

/** 學員端用：讀公開投影（不含電話） */
export async function listPublicStudentsInRegion(region: string): Promise<Student[]> {
  const snap = await getDocs(collection(db, 'rosterPublic', region, 'students'));
  return snap.docs
    .map((d) => normalizeStudent({ ...(d.data() as Student), studentId: d.id, region }))
    .sort((a, b) => a.studentId.localeCompare(b.studentId));
}

export async function saveStudent(student: Student, previousPhone?: string): Promise<void> {
  const assigned = assignedClassroomOf(student);
  await setDoc(studentDoc(student.region, student.studentId), {
    ...student,
    classroomKey: classroomKeyOf(student.region, student.classroom),
    assignedClassroom: assigned,
    assignedClassroomKey: assigned ? classroomKeyOf(student.region, assigned) : '',
    updatedAt: Date.now(),
  });
  await setDoc(
    publicDoc(student.region, student.studentId),
    { ...publicPayload({ ...student, assignedClassroom: assigned }), seriesIds: student.seriesIds ?? [] },
    { merge: true }
  );
  await writeIndexes(student);

  const oldKeys = phoneCandidates(previousPhone ?? '');
  const newKeys = phoneCandidates(student.phone ?? '');
  for (const key of oldKeys) {
    if (key && !newKeys.includes(key)) {
      await removeFromPhoneIndex(key, student.region, student.studentId);
    }
  }
}

async function writeIndexes(student: Student): Promise<void> {
  const base = { region: student.region, name: student.name, studentId: student.studentId };
  await setDoc(indexDoc(student.studentId), { ...base, entries: [base] });
  for (const key of phoneCandidates(student.phone ?? '')) {
    if (key && isValidPhone(key)) await upsertPhoneIndex(key, base);
  }
}

export async function deleteStudent(region: string, studentId: string): Promise<void> {
  const snap = await getDoc(studentDoc(region, studentId)).catch(() => null);
  const phones = phoneCandidates((snap?.data() as Student | undefined)?.phone ?? '');

  const progressSnap = await getDocs(
    collection(db, 'regions', region, 'students', studentId, 'progress')
  );
  if (!progressSnap.empty) {
    const batch = writeBatch(db);
    progressSnap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await deleteDoc(studentDoc(region, studentId));
  await deleteDoc(publicDoc(region, studentId)).catch(() => undefined);
  await deleteDoc(indexDoc(studentId)).catch(() => undefined);
  for (const key of phones) await removeFromPhoneIndex(key, region, studentId);
}

/** 批次刪除（同時清掉進度與登入索引） */
export async function deleteStudents(region: string, studentIds: string[]): Promise<void> {
  const chunk = 4;
  for (let i = 0; i < studentIds.length; i += chunk) {
    await Promise.all(studentIds.slice(i, i + chunk).map((id) => deleteStudent(region, id)));
  }
}

/* ---------------- 名單解析 ---------------- */

export interface RosterRow {
  studentId: string;
  name: string;
  phone: string;
  /** 母班行政組織 */
  classroom: string;
  /** 所屬教室（檔案的教室欄）；undefined＝檔案沒有教室欄 */
  assignedClassroom?: string;
  groupLarge: string;
  groupSmall: string;
  /** 時段（檔案的時段欄）；undefined＝檔案沒有時段欄，匯入時不動既有設定 */
  classSlot?: string;
  role: string;
  /** 未對應到標準欄位的其他欄位（原樣保留） */
  extra: Record<string, string>;
}

type ColumnKey = keyof RosterRow;

const HEADER_MAP: Record<string, ColumnKey> = {
  學員代碼: 'studentId',
  學員編號: 'studentId',
  編號: 'studentId',
  uid: 'studentId',
  id: 'studentId',
  學員姓名: 'name',
  姓名: 'name',
  名字: 'name',
  手機: 'phone',
  手機號碼: 'phone',
  電話: 'phone',
  行動電話: 'phone',
  聯絡電話: 'phone',
  連絡電話: 'phone',
  母班行政組織: 'classroom',
  母班: 'classroom',
  教室: 'assignedClassroom',
  所屬教室: 'assignedClassroom',
  儲訓教室: 'assignedClassroom',
  教室名稱: 'assignedClassroom',
  大組: 'groupLarge',
  小組: 'groupSmall',
  組別: 'groupSmall',
  時段: 'classSlot',
  上課時段: 'classSlot',
  身份別: 'role',
  身份: 'role',
  身分: 'role',
};

interface XlsxApi {
  read: (
    data: ArrayBuffer,
    opts: { type: 'array' }
  ) => { SheetNames: string[]; Sheets: Record<string, unknown> };
  utils: {
    sheet_to_json: (ws: unknown, opts: { header: 1; raw: false; defval: string }) => unknown[][];
  };
}

/** 從二維陣列（Excel 工作表）解析名單；自動找表頭列 */
export function parseRosterMatrix(matrix: string[][]): { rows: RosterRow[]; errors: string[] } {
  const errors: string[] = [];
  const clean = matrix.map((r) => (r ?? []).map((c) => String(c ?? '').trim()));

  const headerIndex = clean.findIndex((row) =>
    row.some((cell) => {
      const key = cell.replace(/\s/g, '');
      return key in HEADER_MAP || key.toLowerCase() in HEADER_MAP;
    })
  );
  if (headerIndex < 0) return { rows: [], errors: ['找不到表頭（需要「學員代碼」與「學員姓名」欄）'] };

  const header = clean[headerIndex].map((c) => c.replace(/\s/g, ''));
  const cols: (ColumnKey | null)[] = header.map(
    (c) => HEADER_MAP[c] ?? HEADER_MAP[c.toLowerCase()] ?? null
  );

  const rows: RosterRow[] = [];
  for (let i = headerIndex + 1; i < clean.length; i += 1) {
    const cells = clean[i];
    if (!cells.some(Boolean)) continue;

    const pick = (key: ColumnKey): string => {
      const idx = cols.indexOf(key);
      return idx >= 0 ? cells[idx] ?? '' : '';
    };

    // 未對應到標準欄位的欄位，原樣保留（儲訓類別、初培重培…）；
    // 區域、系列由系統欄位處理，不重複存入
    const extra: Record<string, string> = {};
    header.forEach((title, idx) => {
      if (!title || cols[idx] || title === '區域' || title === '系列') return;
      const value = (cells[idx] ?? '').trim();
      if (value) extra[title] = value;
    });

    const studentId = normalizeCode(pick('studentId'));
    const name = pick('name');
    if (!studentId && !name) continue;

    if (!studentId) {
      errors.push(`第 ${i + 1} 列「${name}」：沒有學員代碼`);
      continue;
    }
    if (!isValidCode(studentId)) {
      errors.push(`第 ${i + 1} 列：學員代碼「${pick('studentId')}」格式不對`);
      continue;
    }
    if (!name) {
      errors.push(`第 ${i + 1} 列（${studentId}）：沒有姓名`);
      continue;
    }

    const rawPhone = pick('phone');
    // 表頭沒對到（或欄位空白）時，掃描整列找手機樣式
    const fallbackPhone =
      rawPhone ||
      cells.map((c) => c.trim()).find((c) => /^[\s'’"`]*0\d{8,9}$/.test(c)) ||
      '';
    const phone = normalizePhone(fallbackPhone);
    if (fallbackPhone && !isValidPhone(phone)) {
      errors.push(`第 ${i + 1} 列（${name}）：手機「${fallbackPhone}」格式不對，已略過手機欄位`);
    }

    rows.push({
      studentId,
      name,
      phone: isValidPhone(phone) ? phone : '',
      classroom: pick('classroom'),
      assignedClassroom: cols.includes('assignedClassroom')
        ? pick('assignedClassroom')
        : undefined,
      groupLarge: pick('groupLarge'),
      groupSmall: pick('groupSmall'),
      classSlot: cols.includes('classSlot') ? pick('classSlot') : undefined,
      role: pick('role'),
      extra,
    });
  }

  if (rows.length === 0 && errors.length === 0) errors.push('沒有可匯入的資料列');
  return { rows, errors };
}

function splitLine(line: string, delim: string): string[] {
  if (delim !== ',') return line.split(delim).map((c) => c.trim());
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parseRosterText(text: string): { rows: RosterRow[]; errors: string[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return { rows: [], errors: ['沒有資料'] };
  const delim = lines[0].includes('\t') ? '\t' : ',';
  return parseRosterMatrix(lines.map((l) => splitLine(l, delim)));
}

export async function parseRosterFile(file: File): Promise<{ rows: RosterRow[]; errors: string[] }> {
  if (/\.(csv|txt)$/i.test(file.name)) {
    return parseRosterText(await file.text());
  }
  const mod = (await import('xlsx')) as unknown as { default?: XlsxApi };
  const XLSX: XlsxApi = mod.default ?? (mod as unknown as XlsxApi);
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return { rows: [], errors: ['檔案裡沒有工作表'] };
  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  return parseRosterMatrix(matrix as string[][]);
}

export interface ImportResult {
  created: number;
  duplicates: string[];
}

export interface ImportOptions {
  /** 指定系列（會被加入學員的 seriesIds，不覆蓋既有系列） */
  seriesId?: string;
  /** 上傳者是教室窗口時的預設所屬教室（檔案有教室欄時以檔案為主） */
  classroom?: string;
}

export async function importRoster(
  region: string,
  rows: RosterRow[],
  options: ImportOptions = {}
): Promise<ImportResult> {
  const byId = new Map<string, RosterRow>();
  const duplicates: string[] = [];
  for (const row of rows) {
    if (byId.has(row.studentId)) duplicates.push(`${row.name}（${row.studentId}）`);
    byId.set(row.studentId, row);
  }

  const entries = [...byId.entries()];
  // 匯入前先記下既有電話，之後才能把改號的學員從舊號碼索引移除
  const existingBefore = await listStudentsInRegion(region, options.classroom).catch(
    () => [] as Student[]
  );
  const oldPhoneById = new Map(existingBefore.map((s) => [s.studentId, s.phone ?? '']));
  const knownIds = new Set(existingBefore.map((s) => s.studentId));
  let nextImportOrder =
    existingBefore.reduce((m, s) => Math.max(m, s.importOrder ?? 0), 0) + 1;
  let created = 0;
  for (let i = 0; i < entries.length; i += 200) {
    const batch = writeBatch(db);
    for (const [studentId, row] of entries.slice(i, i + 200)) {
      const index = { region, name: row.name, studentId };
      // 所屬教室：檔案有教室欄以檔案為主（空白則用上傳窗口預設）；
      // 檔案沒有教室欄時，教室窗口上傳預設為該教室，區域／總管理員上傳則不動既有設定。
      const assigned =
        row.assignedClassroom !== undefined
          ? row.assignedClassroom || options.classroom || ''
          : options.classroom;
      batch.set(
        studentDoc(region, studentId),
        {
          studentId,
          name: row.name,
          phone: row.phone || '',
          region,
          classroom: row.classroom,
          classroomKey: classroomKeyOf(region, row.classroom),
          ...(assigned !== undefined
            ? {
                assignedClassroom: assigned,
                assignedClassroomKey: assigned ? classroomKeyOf(region, assigned) : '',
              }
            : {}),
          groupLarge: row.groupLarge,
          groupSmall: row.groupSmall,
          ...(row.classSlot !== undefined ? { classSlot: row.classSlot } : {}),
          role: row.role,
          extra: row.extra,
          ...(knownIds.has(studentId) ? {} : { importOrder: nextImportOrder++ }),
          updatedAt: Date.now(),
          ...(options.seriesId ? { seriesIds: arrayUnion(options.seriesId) } : {}),
        },
        { merge: true }
      );
      batch.set(indexDoc(studentId), { ...index, entries: [index] });
      const pub = publicPayload({
        studentId,
        name: row.name,
        region,
        classroom: row.classroom,
        assignedClassroom: assigned ?? '',
        groupLarge: row.groupLarge,
        groupSmall: row.groupSmall,
        classSlot: row.classSlot ?? '',
        role: row.role,
      });
      if (assigned === undefined) delete (pub as Partial<typeof pub>).assignedClassroom;
      if (row.classSlot === undefined) delete (pub as Partial<typeof pub>).classSlot;
      batch.set(
        publicDoc(region, studentId),
        {
          ...pub,
          ...(options.seriesId ? { seriesIds: arrayUnion(options.seriesId) } : {}),
        },
        { merge: true }
      );
      created += 1;
    }
    await batch.commit();
  }

  // 電話索引：一支電話可對應多位學員，依電話分組一次寫入，
  // 並把改了電話的學員從舊號碼索引移除（同號碼其他人保留）。
  const phoneOps = new Map<string, { add: IndexEntry[]; removeIds: Set<string> }>();
  const opFor = (key: string) => {
    let op = phoneOps.get(key);
    if (!op) {
      op = { add: [], removeIds: new Set() };
      phoneOps.set(key, op);
    }
    return op;
  };
  for (const [studentId, row] of entries) {
    const newKeys = phoneCandidates(row.phone).filter((k) => k && isValidPhone(k));
    for (const key of newKeys) opFor(key).add.push({ region, name: row.name, studentId });
    const oldPhone = oldPhoneById.get(studentId);
    if (oldPhone !== undefined) {
      for (const key of phoneCandidates(oldPhone)) {
        if (key && !newKeys.includes(key)) opFor(key).removeIds.add(studentId);
      }
    }
  }
  const opEntries = [...phoneOps.entries()];
  for (let i = 0; i < opEntries.length; i += 10) {
    await Promise.all(
      opEntries.slice(i, i + 10).map(async ([key, op]) => {
        const snap = await getDoc(indexDoc(key)).catch(() => null);
        const addIds = new Set(op.add.map((e) => e.studentId));
        const kept = parseIndexEntries(snap?.data(), key).filter(
          (e) =>
            !(e.region === region && (op.removeIds.has(e.studentId) || addIds.has(e.studentId)))
        );
        await writeIndexEntries(key, [...kept, ...op.add]);
      })
    );
  }

  await setDoc(doc(db, 'regions', region), { name: region, updatedAt: Date.now() }, { merge: true });
  return { created, duplicates };
}
