import { fmtDuration } from '../lib/format';
import { validPassedCount } from '../lib/progress';
import type { Course, CourseProgress, Series } from '../types';

interface Props {
  courses: Course[];
  seriesList: Series[];
  progress: Record<string, CourseProgress>;
  onSelect: (courseId: string) => void;
}

/**
 * Segmented progress: one tick per lesson segment, so the card shows the
 * actual structure of the course instead of a generic progress bar.
 * Long courses fall back to a single bar.
 */
function SegmentProgress({ done, total }: { done: number; total: number }) {
  if (total === 0) return null;
  if (total > 12) {
    return (
      <div className="bar" aria-hidden="true">
        <div
          className="bar-fill"
          style={{ transform: `scaleX(${Math.min(done / total, 1)})` }}
        />
      </div>
    );
  }
  return (
    <div className="segment-ticks" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={[
            'segment-tick',
            i < done ? 'is-done' : '',
            i === done && done > 0 && done < total ? 'is-next' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        />
      ))}
    </div>
  );
}

export default function CourseList({ courses, seriesList, progress, onSelect }: Props) {
  if (courses.length === 0) {
    return (
      <div className="panel empty-state">
        <h1>目前沒有可上的課程</h1>
        <p className="hint mt-8">
          課程可能尚未上架，或你的名單尚未加入系列。請向所屬窗口確認。
        </p>
      </div>
    );
  }

  const groups: { id: string; title: string; items: Course[] }[] = [];
  for (const s of seriesList) {
    const items = courses.filter((c) => c.seriesId === s.seriesId);
    if (items.length) groups.push({ id: s.seriesId, title: s.name, items });
  }
  const loose = courses.filter((c) => !c.seriesId || !seriesList.some((s) => s.seriesId === c.seriesId));
  if (loose.length) groups.push({ id: '__none', title: '其他課程', items: loose });

  const completed = courses.filter((course) => {
    const total = course.segments.length;
    return total > 0 && validPassedCount(progress[course.courseId]?.passed, total) >= total;
  }).length;

  return (
    <div className="course-list">
      <div className="list-head">
        <h1>課程</h1>
        <p className="hint">
          共 {courses.length} 門
          {completed > 0 && <>・已完成 {completed} 門</>}
        </p>
      </div>

      {groups.map((g) => (
        <section key={g.id} className="series-block">
          <h2 className="series-title">{g.title}</h2>
          <div className="cards">
            {g.items.map((course) => {
              const p = progress[course.courseId];
              const total = course.segments.length;
              const done = validPassedCount(p?.passed, total);
              const watched = p?.watchedSec ?? 0;
              const state = done >= total && total > 0 ? '已完成' : done > 0 ? '進行中' : '未開始';
              const stateKey = done >= total && total > 0 ? 'done' : done > 0 ? 'doing' : 'idle';

              return (
                <button key={course.courseId} className="card" onClick={() => onSelect(course.courseId)}>
                  <div className="card-top">
                    <span className={`state-dot ${stateKey}`}>{state}</span>
                    {course.teacher && <span className="card-teacher">{course.teacher}</span>}
                  </div>
                  <h3>{course.title}</h3>
                  <p className="card-desc">{course.description || '　'}</p>
                  <SegmentProgress done={done} total={total} />
                  <p className="card-progress">
                    {total > 0 ? (
                      <>
                        已通過 {done} / {total} 段
                        {watched > 0 && <>・已學習 {fmtDuration(watched)}</>}
                      </>
                    ) : (
                      '尚無段落'
                    )}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
