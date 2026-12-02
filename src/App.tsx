import { useCallback, useEffect, useMemo, useState } from 'react';
import AdminApp from './components/admin/AdminApp';
import CourseList from './components/CourseList';
import LessonView from './components/LessonView';
import StudentGate from './components/StudentGate';
import { IconBook } from './components/Icons';
import { withTimeout } from './lib/async';
import { listAllCourses } from './lib/coursesRepo';
import { emptyProgress, loadAllLocal, saveLocal } from './lib/progress';
import { loadAllProgress, saveProgressFor } from './lib/progressRepo';
import { loadSettings, DEFAULT_SETTINGS } from './lib/settings';
import { listSeries } from './lib/series';
import type { AppSettings, Course, CourseProgress, Series, Student } from './types';

type Route = { view: 'list' } | { view: 'course'; id: string } | { view: 'admin' };

const BINDING_KEY = 'buke.student.v1';

function loadBinding(): Student | null {
  try {
    const raw = localStorage.getItem(BINDING_KEY);
    return raw ? (JSON.parse(raw) as Student) : null;
  } catch {
    return null;
  }
}

function parseRoute(): Route {
  const h = window.location.hash;
  if (/^#\/admin/.test(h)) return { view: 'admin' };
  const m = h.match(/^#\/c\/(.+)$/);
  if (m) return { view: 'course', id: decodeURIComponent(m[1]) };
  return { view: 'list' };
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute());
  const [student, setStudent] = useState<Student | null>(() => loadBinding());
  const [guest, setGuest] = useState(false);
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [progress, setProgress] = useState<Record<string, CourseProgress>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [seriesList, setSeriesList] = useState<Series[]>([]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  /* 不使用 Firebase Auth：學員以電話識別，管理員以密碼識別 */
  const reloadCourses = useCallback(() => {
    setLoadError(null);
    withTimeout(listAllCourses())
      .then(setCourses)
      .catch((e: unknown) => {
        setCourses([]);
        setLoadError(
          '無法讀取課程資料：' +
            (e instanceof Error ? e.message : String(e)) +
            '（請確認 Firestore 規則已部署、網路正常）'
        );
      });
  }, []);

  useEffect(() => {
    reloadCourses();
  }, [reloadCourses]);

  useEffect(() => {
    loadSettings()
      .then(setSettings)
      .catch(() => undefined);
    listSeries()
      .then(setSeriesList)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!student) {
      setProgress(loadAllLocal());
      return;
    }
    withTimeout(loadAllProgress(student.region, student.studentId), 12000)
      .then(setProgress)
      .catch(() => setProgress(loadAllLocal()));
  }, [student]);

  const published = useMemo(() => {
    const list = (courses ?? []).filter((c) => c.isPublished);
    if (!student) return list;
    // 有系列設定的課程，只給該系列的學員看；未分類的維持公開
    return list.filter((c) => !c.seriesId || student.seriesIds.includes(c.seriesId));
  }, [courses, student]);

  const activeCourse = useMemo(
    () =>
      route.view === 'course' ? (courses ?? []).find((c) => c.courseId === route.id) ?? null : null,
    [route, courses]
  );

  const handleSaveProgress = useCallback(
    (p: CourseProgress) => {
      setProgress((prev) => ({ ...prev, [p.courseId]: p }));
      if (student) void saveProgressFor(student.region, student.studentId, p).catch(() => undefined);
      else saveLocal(p);
    },
    [student]
  );

  const handleBound = (s: Student) => {
    setStudent(s);
    setGuest(false);
    try {
      localStorage.setItem(BINDING_KEY, JSON.stringify(s));
    } catch {
      /* 無痕模式 */
    }
  };

  const handleSwitchStudent = () => {
    localStorage.removeItem(BINDING_KEY);
    setStudent(null);
    setProgress({});
    setGuest(false);
  };

  const open = (courseId: string) => {
    window.location.hash = `#/c/${encodeURIComponent(courseId)}`;
  };

  const close = () => {
    if (window.location.hash) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    setRoute({ view: 'list' });
  };

  const needGate = route.view !== 'admin' && !student && (!guest || !settings.allowGuestView);

  return (
    <div className="app">
      <header className="app-header">
        <button className="brand" onClick={close}>
          <span className="brand-mark" aria-hidden="true">
            <IconBook />
          </span>
          <span>
            <span className="brand-title">線上學習系統</span>
            <span className="brand-sub">課程影片與學習進度</span>
          </span>
        </button>

        {route.view === 'admin' ? (
          <span className="anon-badge">管理後台</span>
        ) : student ? (
          <span className="who">
            <span className="who-name">
              {student.name}
              <span className="who-region">{student.region}</span>
            </span>
            <button className="link-btn" onClick={handleSwitchStudent}>
              換人
            </button>
          </span>
        ) : (
          <span className="anon-badge">未登入・進度不記錄</span>
        )}
        {route.view !== 'admin' && (
          <a className="admin-link" href="#/admin" title="管理後台">
            管理
          </a>
        )}
      </header>

      <main className="app-main">
        {route.view === 'admin' ? (
          <AdminApp />
        ) : needGate ? (
          <StudentGate
            onBound={handleBound}
            onSkip={() => setGuest(true)}
            allowGuest={settings.allowGuestView}
          />
        ) : courses === null ? (
          <p className="hint">正在載入課程…</p>
        ) : route.view === 'course' ? (
          activeCourse ? (
            <LessonView
              key={activeCourse.courseId}
              course={activeCourse}
              initialProgress={progress[activeCourse.courseId] ?? emptyProgress(activeCourse.courseId)}
              onSaveProgress={handleSaveProgress}
              onExit={close}
              student={student}
            />
          ) : (
            <div className="panel">
              <p>找不到這門課程，可能已被刪除或連結有誤。</p>
              <p style={{ marginTop: 10 }}>
                <button className="btn small" onClick={close}>
                  回課程列表
                </button>
              </p>
            </div>
          )
        ) : (
          <>
            {!student && (
              <div className="notice warn" style={{ marginBottom: 16 }}>
                訪客模式，不記錄進度。
                <button className="link-btn" onClick={handleSwitchStudent}>
                  輸入手機號碼
                </button>
              </div>
            )}
            {loadError && (
              <div className="notice warn" style={{ marginBottom: 16 }}>
                <p>{loadError}</p>
                <p style={{ marginTop: 8 }}>
                  <button className="btn small" onClick={reloadCourses}>
                    重新載入
                  </button>
                </p>
              </div>
            )}
            <CourseList courses={published} seriesList={seriesList} progress={progress} onSelect={open} />
          </>
        )}
      </main>

    </div>
  );
}
