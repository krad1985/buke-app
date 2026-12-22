import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SegmentCard from './SegmentCard';
import TimecodePicker from './TimecodePicker';
import { saveCourse } from '../../lib/coursesRepo';
import { courseVideo, parseVideoUrl } from '../../lib/video';
import { logEvent } from '../../lib/audit';
import type { Course, Segment, Series } from '../../types';

interface Props {
  course: Course;
  series: Series[];
  onSaved: () => void;
  onCancel: () => void;
}

function validate(c: Course): string[] {
  const errs: string[] = [];
  if (!c.title.trim()) errs.push('請填課程名稱');
  if (!(c.videoId ?? '').trim() && !(c.youtubeVideoId ?? '').trim()) {
    errs.push('請填影片 ID');
  }
  if (c.videoProvider === 'vimeo' && !/^\d+$/.test((c.videoId ?? '').trim())) {
    errs.push('Vimeo 影片 ID 應為數字');
  }
  if (c.segments.length === 0) errs.push('至少要有一個段落');

  c.segments.forEach((seg, i) => {
    const n = i + 1;
    if (seg.endSec <= seg.startSec) errs.push(`第 ${n} 段：結束時間要晚於開始時間`);
    if (!c.freeNavigation && seg.questions.length === 0) errs.push(`第 ${n} 段：至少要有一題`);
    if (seg.passRule === 'minCorrect' && (seg.minCorrectCount ?? 1) > seg.questions.length)
      errs.push(`第 ${n} 段：需答對題數（${seg.minCorrectCount}）大於題目總數（${seg.questions.length}），學員永遠無法通過`);
    seg.questions.forEach((q, qi) => {
      const tag = `第 ${n} 段第 ${qi + 1} 題`;
      if (!q.prompt.trim()) errs.push(`${tag}：題目不可空白`);
      if (q.options.length < 2) errs.push(`${tag}：至少要有兩個選項`);
      if (q.options.some((o) => !o.text.trim())) errs.push(`${tag}：選項內容不可空白`);
      if (q.correctKeys.length === 0) errs.push(`${tag}：請勾選正解`);
      if (q.correctKeys.some((k) => !q.options.some((o) => o.key === k)))
        errs.push(`${tag}：正解對不到任何選項`);
      if (q.type !== 'multiple' && q.correctKeys.length > 1) errs.push(`${tag}：單選題只能有一個正解`);
    });

    const next = c.segments[i + 1];
    if (next && seg.endSec > next.startSec) errs.push(`第 ${n} 段與第 ${n + 1} 段的時間重疊`);
  });

  return errs;
}

export default function CourseEditor({ course, series, onSaved, onCancel }: Props) {
  const [draft, setDraft] = useState<Course>(() => JSON.parse(JSON.stringify(course)) as Course);
  const [now, setNow] = useState(0);
  const [duration, setDuration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [errorNonce, setErrorNonce] = useState(0);
  const [segmentOrderChanged, setSegmentOrderChanged] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const initialDraft = useMemo(() => JSON.stringify(course), [course]);
  const hasUnsavedChanges = JSON.stringify(draft) !== initialDraft;

  // 錯誤列在段落最下方，出現時捲過去，避免按下儲存像沒反應
  useEffect(() => {
    if (errorNonce > 0) {
      errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [errorNonce]);

  const handleTick = useCallback((sec: number, dur: number) => {
    setNow(sec);
    if (dur > 0) setDuration(dur);
  }, []);

  const errors = useMemo(() => validate(draft), [draft]);

  const patch = (p: Partial<Course>) => setDraft((prev) => ({ ...prev, ...p }));

  const updateSegment = (index: number, seg: Segment) => {
    setDraft((prev) => ({
      ...prev,
      segments: prev.segments.map((s, i) => (i === index ? seg : s)),
    }));
  };

  const addSegment = () => {
    setDraft((prev) => {
      const last = prev.segments[prev.segments.length - 1];
      const start = last ? last.endSec : 0;
      return {
        ...prev,
        segments: [
          ...prev.segments,
          {
            segIndex: prev.segments.length,
            title: `第 ${prev.segments.length + 1} 段`,
            startSec: start,
            endSec: start + 300,
            passRule: 'allCorrect',
            maxAttempts: 0,
            onFailAction: 'retryQuiz',
            showAnswerAfterFail: false,
            questions: [
              {
                qid: `q-${Date.now().toString(36)}`,
                prompt: '',
                type: 'single',
                options: [
                  { key: 'A', text: '' },
                  { key: 'B', text: '' },
                  { key: 'C', text: '' },
                ],
                correctKeys: ['A'],
              },
            ],
          },
        ],
      };
    });
  };

  const removeSegment = (index: number) => {
    if (!window.confirm(`確定刪除第 ${index + 1} 段？`)) return;
    setSegmentOrderChanged(true);
    setDraft((prev) => ({ ...prev, segments: prev.segments.filter((_, i) => i !== index) }));
  };

  const moveSegment = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= draft.segments.length) return;
    setSegmentOrderChanged(true);
    setDraft((prev) => {
      const list = [...prev.segments];
      [list[index], list[target]] = [list[target], list[index]];
      return { ...prev, segments: list };
    });
  };

  const duplicateSegment = (index: number) => {
    setDraft((prev) => {
      const src = prev.segments[index];
      const copy: Segment = JSON.parse(JSON.stringify(src)) as Segment;
      copy.title = `${src.title}（複本）`;
      copy.questions = copy.questions.map((q) => ({ ...q, qid: `q-${Math.random().toString(36).slice(2, 9)}` }));
      const list = [...prev.segments];
      list.splice(index + 1, 0, copy);
      return { ...prev, segments: list };
    });
  };

  const handlePreview = () => {
    if (
      hasUnsavedChanges &&
      !window.confirm(
        '有未儲存的變更，預覽的是已儲存版本（新課程需先儲存才看得到）。要繼續預覽嗎？'
      )
    ) {
      return;
    }
    window.open(`#/c/${draft.courseId}`, '_blank', 'noopener,noreferrer');
  };

  const handleSave = async () => {
    if (errors.length > 0) {
      setShowErrors(true);
      setErrorNonce((n) => n + 1);
      return;
    }
    setBusy(true);
    setServerError(null);
    try {
      await saveCourse(draft);
      logEvent({ action: 'course.save', target: draft.title, detail: { courseId: draft.courseId, published: draft.isPublished } });
      onSaved();
    } catch (e) {
      setServerError(
        '儲存失敗：' +
          (e instanceof Error ? e.message : String(e)) +
          '（若為 permission-denied，表示這個帳號不在 Firestore 規則的管理員名單內）'
      );
      setErrorNonce((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="editor">
      <div className="editor-top">
        <button className="btn ghost small" onClick={onCancel}>
          ← 回課程列表
        </button>
        <div className="row-gap">
          <button className="btn tiny ghost" type="button" onClick={handlePreview}>
            預覽學員畫面
          </button>
          <button className="btn primary" onClick={handleSave} disabled={busy}>
            {busy ? '儲存中…' : '儲存'}
          </button>
        </div>
      </div>

      <div className="editor-grid">
        <div className="editor-col">
          <section className="panel">
            <h2>課程資料</h2>
            <div className="form-grid">
              <label className="field">
                <span>課程名稱</span>
                <input className="input" value={draft.title} onChange={(e) => patch({ title: e.target.value })} />
              </label>
              <label className="field">
                <span>講師（選填）</span>
                <input className="input" value={draft.teacher ?? ''} onChange={(e) => patch({ teacher: e.target.value })} />
              </label>
              <label className="field span2">
                <span>課程說明</span>
                <textarea
                  className="input"
                  rows={2}
                  value={draft.description}
                  onChange={(e) => patch({ description: e.target.value })}
                />
              </label>
              <label className="field">
                <span>影片來源</span>
                <select
                  className="select"
                  value={draft.videoProvider ?? 'youtube'}
                  onChange={(e) => patch({ videoProvider: e.target.value as 'youtube' | 'vimeo' })}
                >
                  <option value="youtube">YouTube</option>
                  <option value="vimeo">Vimeo</option>
                </select>
              </label>
              <label className="field">
                <span>影片連結或 ID</span>
                <input
                  className="input mono"
                  value={draft.videoId ?? draft.youtubeVideoId ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const parsed = parseVideoUrl(raw);
                    if (parsed) {
                      patch({
                        videoId: parsed.id,
                        videoProvider: parsed.provider,
                        videoHash: parsed.hash ?? '',
                        youtubeVideoId: parsed.provider === 'youtube' ? parsed.id : '',
                      });
                    } else {
                      patch({ videoId: raw.trim() });
                    }
                  }}
                  placeholder={
                    (draft.videoProvider ?? 'youtube') === 'vimeo'
                      ? 'vimeo.com/1222868790/7a467b68ce'
                      : 'dQw4w9WgXcQ 或完整網址'
                  }
                />
              </label>
              {(draft.videoProvider ?? 'youtube') === 'vimeo' && (
                <label className="field">
                  <span>Vimeo 私密 hash（不公開連結的後半段，可留空）</span>
                  <input
                    className="input mono"
                    value={draft.videoHash ?? ''}
                    onChange={(e) => patch({ videoHash: e.target.value.trim() })}
                    placeholder="7a467b68ce"
                  />
                </label>
              )}
              {(draft.videoProvider ?? 'youtube') === 'youtube' ? (
                <p className="hint span2">
                  YouTube 影片不可設為「私人」，公開或不公開皆可，否則學員無法播放。
                </p>
              ) : (
                <p className="hint span2">
                  Vimeo 影片的隱私要設為「任何知道連結的人」，或把本站網域加入允許清單，否則只會顯示無法播放。
                </p>
              )}
              <label className="field">
                <span>系列</span>
                <select
                  className="select"
                  value={draft.seriesId}
                  onChange={(e) => patch({ seriesId: e.target.value })}
                >
                  <option value="">未分類（所有學員可見）</option>
                  {series.map((s) => (
                    <option key={s.seriesId} value={s.seriesId}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>排序（小的在前）</span>
                <input
                  className="input narrow"
                  type="number"
                  value={draft.sortOrder}
                  onChange={(e) => patch({ sortOrder: Number(e.target.value) || 0 })}
                />
              </label>
              <div className="checkline span2">
                <label className="checkline">
                  <input
                    type="checkbox"
                    checked={draft.isPublished}
                    onChange={(e) => patch({ isPublished: e.target.checked })}
                  />
                  <span>上架</span>
                </label>
                <label className="checkline">
                  <input
                    type="checkbox"
                    checked={draft.allowRewatch}
                    onChange={(e) => patch({ allowRewatch: e.target.checked })}
                  />
                  <span>允許重看已通過的段落</span>
                </label>
                <label className="checkline">
                  <input
                    type="checkbox"
                    checked={draft.freeNavigation === true}
                    onChange={(e) => patch({ freeNavigation: e.target.checked })}
                  />
                  <span>自由選看（不需答題解鎖）</span>
                </label>
                <label className="checkline">
                  <input
                    type="checkbox"
                    checked={draft.allowSpeedChange === true}
                    onChange={(e) => patch({ allowSpeedChange: e.target.checked })}
                  />
                  <span>開放調整播放倍數</span>
                </label>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="section-head">
              <h2>段落與題目</h2>
              <button className="btn small" onClick={addSegment}>
                ＋ 新增段落
              </button>
            </div>
            {draft.freeNavigation === true && (
              <p className="hint">自由選看模式不需要題目；之後若關閉，才需要為每個段落補題。</p>
            )}
            {segmentOrderChanged && (
              <p className="notice warn">
                已調整段落順序或刪除段落，既有學員的通過紀錄可能對應到不同段落。
              </p>
            )}
            <div className="seg-list">
              {draft.segments.map((seg, i) => (
                <SegmentCard
                  key={`${seg.segIndex}-${i}`}
                  segment={seg}
                  index={i}
                  total={draft.segments.length}
                  previousEnd={i > 0 ? draft.segments[i - 1].endSec : null}
                  now={now}
                  videoDuration={duration}
                  onChange={(s) => updateSegment(i, s)}
                  onRemove={() => removeSegment(i)}
                  onMove={(dir) => moveSegment(i, dir)}
                  onDuplicate={() => duplicateSegment(i)}
                />
              ))}
              {draft.segments.length === 0 && <p className="hint">尚無段落。</p>}
            </div>
          </section>
        </div>

        <div className="editor-col side">
          <div className="panel sticky">
            <h2>抓時間碼</h2>
            <TimecodePicker video={courseVideo(draft)} onTick={handleTick} />
          </div>
        </div>
      </div>

      {(showErrors || serverError) && (
        <div className="panel error-box" ref={errorRef}>
          {serverError && <p className="form-error">{serverError}</p>}
          {showErrors && errors.length > 0 && (
            <>
              <p className="form-error">還有 {errors.length} 個問題要修：</p>
              <ul>
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
