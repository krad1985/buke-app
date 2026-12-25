import { addDoc, collection } from 'firebase/firestore';
import { auth, db } from './firebase';

/**
 * 稽核紀錄：只寫不改、不刪（規則禁止 update/delete）。
 * 後台不顯示；需要追查時到 Firebase Console → auditLogs 查詢或匯出。
 */
export type AuditAction =
  | 'admin.login'
  | 'admin.create'
  | 'admin.approve'
  | 'admin.reject'
  | 'admin.enable'
  | 'admin.disable'
  | 'admin.remove'
  | 'admin.reset_password'
  | 'admin.password_change'
  | 'admin.grant_add'
  | 'admin.grant_update'
  | 'admin.grant_remove'
  | 'roster.import'
  | 'roster.export'
  | 'roster.delete'
  | 'records.export'
  | 'course.save'
  | 'course.delete'
  | 'course.import'
  | 'series.save'
  | 'series.delete'
  | 'settings.update';

export interface AuditEvent {
  action: AuditAction;
  /** 對象：email、課程 ID、區域… */
  target?: string;
  detail?: Record<string, unknown>;
}

/** fire-and-forget，寫入失敗不影響主要操作 */
/** 目前登入者的歸屬 email（HQ 帳號才有值），寫入紀錄時一併帶上 */
let auditOwner = '';
export function setAuditOwner(owner: string): void {
  auditOwner = owner;
}

function auditDoc(event: AuditEvent) {
  const user = auth.currentUser;
  if (!user) return null;
  return {
    at: Date.now(),
    iso: new Date().toISOString(),
    actorUid: user.uid,
    actorEmail: user.email ?? '',
    action: event.action,
    target: event.target ?? '',
    detail: event.detail ?? {},
    owner: auditOwner,
  };
}

export function logEvent(event: AuditEvent): void {
  const data = auditDoc(event);
  if (!data) return;
  void addDoc(collection(db, 'auditLogs'), data).catch(() => undefined);
}

/**
 * 重要操作（刪除名單）用：等紀錄寫入確認，失敗自動重試一次，
 * 回傳是否寫入成功，讓呼叫端警告操作者，不要刪了卻查不到紀錄。
 */
export async function logEventConfirmed(event: AuditEvent): Promise<boolean> {
  const data = auditDoc(event);
  if (!data) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await addDoc(collection(db, 'auditLogs'), data);
      return true;
    } catch {
      /* 重試一次 */
    }
  }
  return false;
}
