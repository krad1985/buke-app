/** 批次建立教室窗口：檔案解析（姓名、電子郵件、教室；區域由操作者先選，一區一批） */

export interface BatchRow {
  line: number;
  name: string;
  email: string;
  classroom: string;
}

const HEADER_MAP: Record<string, keyof BatchRow> = {
  姓名: 'name',
  名稱: 'name',
  電子郵件: 'email',
  信箱: 'email',
  郵件: 'email',
  email: 'email',
  教室: 'classroom',
  所屬教室: 'classroom',
  教室名稱: 'classroom',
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

export function parseBatchMatrix(matrix: string[][]): { rows: BatchRow[]; errors: string[] } {
  const clean = matrix.map((r) => (r ?? []).map((c) => String(c ?? '').trim()));
  const headerIndex = clean.findIndex((row) =>
    row.some((cell) => {
      const key = cell.replace(/\s/g, '');
      return key in HEADER_MAP || key.toLowerCase() in HEADER_MAP;
    })
  );
  if (headerIndex < 0) {
    return { rows: [], errors: ['找不到表頭（需要「姓名、電子郵件、教室」欄）'] };
  }
  const header = clean[headerIndex].map((c) => c.replace(/\s/g, ''));
  const cols = header.map((c) => HEADER_MAP[c] ?? HEADER_MAP[c.toLowerCase()] ?? null);
  if (!cols.includes('email') || !cols.includes('classroom')) {
    return { rows: [], errors: ['表頭需要「電子郵件」與「教室」欄'] };
  }
  const rows: BatchRow[] = [];
  for (let i = headerIndex + 1; i < clean.length; i += 1) {
    const cells = clean[i];
    if (!cells.some(Boolean)) continue;
    const pick = (key: keyof BatchRow): string => {
      const idx = cols.indexOf(key);
      return idx >= 0 ? cells[idx] ?? '' : '';
    };
    rows.push({
      line: i + 1,
      name: pick('name'),
      email: pick('email').toLowerCase(),
      classroom: pick('classroom'),
    });
  }
  if (rows.length === 0) return { rows, errors: ['沒有可匯入的資料列'] };
  return { rows, errors: [] };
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

export async function parseBatchFile(
  file: File
): Promise<{ rows: BatchRow[]; errors: string[] }> {
  if (/\.(csv|txt)$/i.test(file.name)) {
    const lines = (await file.text()).split(/\r?\n/).filter((l) => l.trim());
    if (lines.length === 0) return { rows: [], errors: ['沒有資料'] };
    const delim = lines[0].includes('\t') ? '\t' : ',';
    return parseBatchMatrix(lines.map((l) => splitLine(l, delim)));
  }
  const mod = (await import('xlsx')) as unknown as { default?: XlsxApi };
  const XLSX: XlsxApi = mod.default ?? (mod as unknown as XlsxApi);
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return { rows: [], errors: ['檔案裡沒有工作表'] };
  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  return parseBatchMatrix(matrix as string[][]);
}

/** 系統產生的初始密碼：避開易混淆字元 */
export function generatePassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const buf = new Uint32Array(10);
  crypto.getRandomValues(buf);
  return [...buf].map((n) => chars[n % chars.length]).join('');
}
