import { useEffect, useId, useState } from 'react';
import { listClassroomNames } from '../../lib/roster';

/**
 * 教室名稱輸入：教室是地名式名稱，對應學員的「所屬教室」（不是母班行政組織）。
 * 提供該區域既有名單出現過的所屬教室清單供選擇，也可手動輸入新教室。
 */
export default function ClassroomNameInput({
  region,
  value,
  onChange,
}: {
  region: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const listId = useId();
  const [names, setNames] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (!region) {
      setNames([]);
      return;
    }
    listClassroomNames(region)
      .then((list) => {
        if (!cancelled) setNames(list);
      })
      .catch(() => {
        if (!cancelled) setNames([]);
      });
    return () => {
      cancelled = true;
    };
  }, [region]);

  return (
    <>
      <input
        className="input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="例：嘉義"
        list={names.length ? listId : undefined}
      />
      {names.length > 0 && (
        <datalist id={listId}>
          {names.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      )}
      <span className="hint">學員的「所屬教室」與此相同，才會出現在此窗口。</span>
    </>
  );
}
