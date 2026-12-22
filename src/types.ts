export type QuestionType = 'single' | 'multiple' | 'trueFalse';

export interface QuestionOption {
  key: string;
  text: string;
}

export interface Question {
  qid: string;
  prompt: string;
  type: QuestionType;
  options: QuestionOption[];
  /** 正解選項的 key；防君子模式下與題目存在同一份文件 */
  correctKeys: string[];
  explanation?: string;
}

export type PassRule = 'allCorrect' | 'minCorrect';
export type OnFailAction = 'retryQuiz' | 'rewatch';

export interface Segment {
  segIndex: number;
  title: string;
  /** 段落起點（秒）。手動指定，因為要依內容切段 */
  startSec: number;
  /** 段落終點（秒），播放到此為止並跳出題目 */
  endSec: number;
  passRule: PassRule;
  minCorrectCount?: number;
  /** 可作答次數上限，0 = 不限 */
  maxAttempts: number;
  onFailAction: OnFailAction;
  showAnswerAfterFail: boolean;
  questions: Question[];
}

export type VideoProvider = 'youtube' | 'vimeo';

export interface Course {
  courseId: string;
  /** 所屬系列；空字串表示未分類（只有總管理員看得到） */
  seriesId: string;
  /** 影片來源；舊資料沒有這個欄位時視為 youtube */
  videoProvider?: VideoProvider;
  /** YouTube 影片 ID 或 Vimeo 數字 ID */
  videoId?: string;
  /** Vimeo 不公開連結的 h= 參數（YouTube 不使用） */
  videoHash?: string;
  /** 舊欄位：僅供相容讀取 */
  youtubeVideoId?: string;
  title: string;
  description: string;
  teacher?: string;
  isPublished: boolean;
  sortOrder: number;
  /** 是否允許重看已通過的段落 */
  allowRewatch: boolean;
  /** 自由選看：不需答題解鎖，任何段落都能直接點開 */
  freeNavigation?: boolean;
  /** 是否開放學員調整播放倍數（未設定＝不開放） */
  allowSpeedChange?: boolean;
  segments: Segment[];
}

export interface AnswerRecord {
  qid: string;
  selected: string[];
  correct: boolean;
}

/** 學員名單（doc ID = 學員代碼） */
export interface Student {
  /** 學員代碼，例如 TW00100001；同時是資料庫文件 ID */
  studentId: string;
  name: string;
  /** 手機（選填），可作為登入依據 */
  phone?: string;
  /** 母班行政組織（學員原本的母班，不等於這次儲訓班所屬教室，不用來區分教室） */
  classroom: string;
  /** 所屬教室（這次儲訓班的教室，地名式名稱）；教室窗口依此欄位看名單與記錄 */
  assignedClassroom?: string;
  /** 所屬教室索引，格式「區域/教室」（查詢與規則判斷用） */
  assignedClassroomKey?: string;
  /** 舊欄位（加入來源）：新資料不再寫入，僅供舊資料過渡判讀 */
  addedByClassroom?: string;
  addedByClassroomKey?: string;
  /** 大組 */
  groupLarge: string;
  /** 小組 */
  groupSmall: string;
  /** 時段（同週多個時段的班，組別可能同名，靠時段區分；未設定為空字串） */
  classSlot?: string;
  /** 身份別：學員／輔導員… */
  role: string;
  region: string;
  /** 可觀看的系列（可跨系列） */
  seriesIds: string[];
  /** 匯入順序（名單排序用；重新匯入既有學員不改變） */
  importOrder?: number;
  /** 匯入時保留的其他欄位（儲訓類別、初培重培、出席率…），鍵為原始表頭 */
  extra?: Record<string, string>;
  updatedAt: number;
}

export type AdminRole = 'super' | 'series' | 'region' | 'classroom' | 'hq';

/** 單一權限（一個帳號可以有多個） */
export interface AdminGrant {
  id: string;
  role: 'series' | 'region' | 'classroom';
  region: string;
  classroom: string;
  seriesIds: string[];
  /**
   * 區域／教室窗口可查看學習記錄的系列。
   * undefined＝全部系列（含之後新增，舊資料與未設定者）；
   * 陣列＝只看清單內的系列（空陣列＝都不能看）。
   */
  recordSeriesIds?: string[];
}

/** 註冊時填寫的申請內容 */
export interface AdminRequest {
  role: 'series' | 'region' | 'classroom';
  region: string;
  classroom: string;
  seriesIds: string[];
  note: string;
}

/** 管理員（doc ID = Firebase Auth uid） */
export interface AdminProfile {
  /** Firebase Auth uid，也是資料庫文件 ID */
  account: string;
  email: string;
  name: string;
  enabled: boolean;
  /** 已註冊但尚未核准 */
  pending?: boolean;
  request?: AdminRequest;
  createdAt?: number;
  /** 由 grants 推導：可管理的區域（給規則判斷用） */
  managedRegions?: string[];
  /** 由 grants 推導：可管理的教室，格式「區域/教室」（給規則判斷用） */
  classroomScopes?: string[];
  /** 總管理員：全權，不需要 grants */
  superAdmin: boolean;
  /** HQ 共用帳號（唯讀、不綁區域） */
  hq?: boolean;
  /** HQ 帳號的歸屬 email（對應當初設定短碼的總管理員） */
  owner?: string;
  /** 可切換的身分 */
  grants: AdminGrant[];
  /** 以下由「目前身分」推導，供畫面使用，不寫回資料庫 */
  role: AdminRole;
  region: string;
  classroom: string;
  seriesIds: string[];
  /** 目前身分可查看學習記錄的系列；undefined＝全部（總管理員／HQ／未設定） */
  recordSeriesIds?: string[];
}

/** 系列課程 */
export interface Series {
  seriesId: string;
  name: string;
  sortOrder: number;
}

export interface AppSettings {
  /** 未登入（訪客）是否可查看課程 */
  allowGuestView: boolean;
}

export interface CourseProgress {
  courseId: string;
  /** 目前進行中的段落下標（0-based）；等於 segments.length 表示全部完成 */
  activeIndex: number;
  /** 已通過的段落下標 */
  passed: number[];
  /** 各段落累計作答次數 */
  attempts: Record<string, number>;
  lastPositionSec: number;
  updatedAt: number;
  /** 累計學習時數（秒）：通過的段落長度加總 */
  watchedSec?: number;
}
