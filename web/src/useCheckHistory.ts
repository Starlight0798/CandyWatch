import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import type { History, Run } from "./types";

const autoLimit = 1000;

export const verdicts = {
  abnormal: t("全部异常", "All non-passes"),
  wrong: t("答案错误", "Wrong answer"),
  format: t("格式错误", "Invalid format"),
  incomplete: t("未完成", "Incomplete"),
  timeout: t("超时", "Timeout"),
  error: t("请求错误", "Request error"),
  pass: t("通过", "Passed"),
};

// Never splice two ranges without proving they meet. Page backwards from the
// new head until we reach our high-water mark, independent of snapshot size.
export async function catchUp(
  load: (suffix: string) => Promise<History>,
  after: number,
) {
  const rows: Run[] = [];
  let before = "";
  for (;;) {
    const page = await load(`&after=${after}${before}`);
    rows.push(...page.rows);
    // Bound automatic work after long absences. Older pages stay reachable
    // through the regular cursor; don't append stale rows across a gap.
    if (!page.more || rows.length >= autoLimit)
      return { rows, more: page.more };
    before = `&before=${rows.at(-1)!.id}`;
  }
}

export function useCheckHistory(
  api: (url: string) => Promise<History>,
  key: string,
  path: string,
  recent: Run[],
  paused: boolean,
) {
  const current = useRef<{ key: string; cursor?: number }>({ key: "" });
  const [history, set] = useState<History>();
  const [error, fail] = useState("");
  const latest = recent[0]?.id;
  useEffect(() => {
    current.current = { key };
    set(undefined);
    fail("");
  }, [key]);
  useEffect(() => {
    const session = current.current;
    if (!key || (paused && session.cursor !== undefined)) return;
    let active = true;
    const after = session.cursor;
    const reset = !after || !latest || latest < after;
    const load = (suffix: string) => api(path + suffix);
    const request = reset ? load("") : catchUp(load, after);
    request
      .then((page) => {
        if (!active) return;
        session.cursor = Math.max(latest ?? 0, page.rows[0]?.id ?? 0);
        fail("");
        set((prev) => {
          if (reset || !prev || page.more) return page;
          const updates = new Map(recent.map((r) => [r.id, r]));
          // Keep long-running tabs bounded without discarding the extra
          // capacity the user requested by manually loading older pages.
          const limit = Math.max(autoLimit, prev.rows.length);
          const rows = [
            ...page.rows,
            ...prev.rows.map((r) => updates.get(r.id) ?? r),
          ];
          return {
            rows: rows.slice(0, limit),
            more: prev.more || rows.length > limit,
          };
        });
      })
      .catch((err) => {
        if (active) fail(String(err));
      });
    return () => {
      active = false;
    };
    // The moving window's timestamps change on every tick, but only a new
    // snapshot head or a changed selection requires a history request.
  }, [key, latest, paused]);

  async function older() {
    const session = current.current;
    const tail = history?.rows.at(-1);
    if (!tail || session.key !== key) return;
    const page = await api(`${path}&before=${tail.id}`);
    if (session === current.current)
      set((prev) =>
        prev && prev.rows.at(-1)?.id === tail.id
          ? { rows: [...prev.rows, ...page.rows], more: page.more }
          : prev,
      );
  }
  return {
    history,
    historyError: error,
    older,
    pending:
      paused &&
      latest !== undefined &&
      latest > (current.current.cursor ?? latest),
  };
}
