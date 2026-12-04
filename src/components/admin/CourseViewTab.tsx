import { useEffect, useMemo, useState } from 'react';
import { listAllCourses } from '../../lib/coursesRepo';
import { listSeries } from '../../lib/series';
import { fmtTime } from '../../lib/format';
import type { Course, Series } from '../../types';

const TYPE_LABEL: Record<string, string> = {
  single: '單選',
  multiple: '多選',
  trueFalse: '是非',
};

const PASS_LABEL = (seg: Course['segments'][number]) =>
  seg.passRule === 'minCorrect'
    ? `答對 ${seg.minCorrectCount ?? seg.questions.length} 題即通過`
    : '全部答對才通過';

/**
 * 課程檢視（HQ 用，唯讀）：看上架狀態、各段時間、題目與正確答案。
 * 不提供任何編輯功能。
 */
export default function CourseViewTab() {
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [series, setSeries] = useState<Series[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listAllCourses()
      .then(setCourses)
      .catch((e: unknown) => setError('讀取課程失敗：' + (e instanceof Error ? e.message : String(e))));
    listSeries()
      .then(setSeries)
      .catch(() => undefined);
  }, []);

  const seriesName = (id: string) => (id ? series.find((s) => s.seriesId === id)?.name ?? id : '未指定');

  const current = useMemo<Course | null>(
    () => courses?.find((c) => c.courseId === selectedId) ?? courses?.[0] ?? null,
    [courses, selectedId]
  );

  const videoUrl = (c: Course) => {
    if (!c.videoId) return '';
    return c.videoProvider === 'vimeo'
      ? `https://vimeo.com/${c.videoId}`
      : `https://www.youtube.com/watch?v=${c.videoId}`;
  };

  return (
    <div className="admin-home">
      <div className="admin-toolbar">
        <h2>課程檢視</h2>
        <span className="hint">唯讀，僅供檢視</span>
      </div>

      {error && <p className="form-error">{error}</p>}
      {courses === null ? (
        <p className="hint">載入中…</p>
      ) : courses.length === 0 ? (
        <div className="panel empty-state">
          <p>目前沒有課程。</p>
        </div>
      ) : (
        <div className="course-view">
          <div className="panel course-view-list">
            {courses.map((c) => (
              <button
                key={c.courseId}
                type="button"
                className={`course-view-item ${current?.courseId === c.courseId ? 'active' : ''}`}
                onClick={() => setSelectedId(c.courseId)}
              >
                <strong>{c.title}</strong>
                <span className="hint">
                  {seriesName(c.seriesId)}・{c.isPublished ? '已上架' : '未上架'}・{c.segments.length} 段
                </span>
              </button>
            ))}
          </div>

          {current && (
            <div className="panel course-view-detail">
              <h3>{current.title}</h3>
              <p className="hint" style={{ marginTop: 6 }}>
                系列：{seriesName(current.seriesId)}　｜　狀態：{current.isPublished ? '已上架' : '未上架'}　｜　講師：
                {current.teacher || '未填'}
              </p>
              {current.description && <p style={{ marginTop: 8 }}>{current.description}</p>}
              <p className="hint" style={{ marginTop: 8 }}>
                影片：{current.videoProvider === 'vimeo' ? 'Vimeo' : 'YouTube'} {current.videoId || '（未設定）'}
                {videoUrl(current) && (
                  <>
                    {' '}
                    <a href={videoUrl(current)} target="_blank" rel="noreferrer">
                      開啟
                    </a>
                  </>
                )}
                　｜　可重看：{current.allowRewatch ? '是' : '否'}　｜　自由跳段：{current.freeNavigation ? '是' : '否'}
              </p>

              <h3 style={{ marginTop: 20 }}>段落與測驗</h3>
              {current.segments.length === 0 && <p className="hint">尚未設定段落。</p>}
              <div className="hv-segments">
                {current.segments.map((seg) => (
                  <div key={seg.segIndex} className="seg-card">
                    <div className="seg-card-head">
                      <span className="seg-num">第 {seg.segIndex + 1} 段</span>
                      <strong>{seg.title}</strong>
                      <span className="hint mono">
                        {fmtTime(seg.startSec)} – {fmtTime(seg.endSec)}
                      </span>
                    </div>
                    <p className="hint">
                      {PASS_LABEL(seg)}　｜　作答次數上限：{seg.maxAttempts > 0 ? seg.maxAttempts : '不限'}　｜　失敗後：
                      {seg.onFailAction === 'rewatch' ? '重看本段' : '重新作答'}　｜　顯示正解：
                      {seg.showAnswerAfterFail ? '是' : '否'}
                    </p>

                    <div className="hv-questions">
                      {seg.questions.length === 0 && <p className="hint">本段沒有題目。</p>}
                      {seg.questions.map((q, qi) => (
                        <div key={q.qid} className="q-card">
                          <p>
                            <span className="q-index">{qi + 1}</span>{' '}
                            {q.prompt}
                            <em className="q-tag">{TYPE_LABEL[q.type] ?? q.type}</em>
                          </p>
                          <ul className="hv-options">
                            {q.options.map((opt) => {
                              const correct = q.correctKeys.includes(opt.key);
                              return (
                                <li key={opt.key} className={correct ? 'hv-correct' : ''}>
                                  <span className="opt-key">{opt.key}</span> {opt.text}
                                  {correct && <span className="opt-mark">　✓ 正解</span>}
                                </li>
                              );
                            })}
                          </ul>
                          {q.explanation && <p className="hint">解析：{q.explanation}</p>}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
