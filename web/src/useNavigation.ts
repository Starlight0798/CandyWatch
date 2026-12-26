import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readRange, type Selection } from "./Window";
import { allVersions, currentVersion, readQuestionVersion, setQuestionVersion } from "./question";
import { verdicts } from "./useCheckHistory";
import type { Run } from "./types";

// Stable public names, independent of UI language and sidebar grouping.
const pages = [
  "overview",
  "monitors",
  "providers",
  "history",
  "rounds",
  "events",
  "usage",
  "notifications",
  "compare",
  "prices",
  "routing",
  "fingerprints",
  "incidents",
  "simulator",
  "changes",
  "storage",
  "billing",
  "sharing",
];
const orders = ["manual", "priority", "latency", "name"];

function readRoute<H extends string>(
  statuses: H[],
  tabs: readonly (readonly [string, string])[],
) {
  const p = new URLSearchParams(location.search);
  const monitor = p.get("monitor") ?? "";
  const page = Math.max(
    0,
    pages.indexOf(p.get("page") ?? (monitor ? "monitors" : "overview")),
  );
  const focus = page === 1 || page === 3 ? monitor : "";
  const status = p.get("status") ?? "";
  const tab = p.get("tab");
  const order = p.get("order") ?? "";
  const run = Number(p.get("run"));
  return {
    page,
    focus,
    range: readRange(p),
    filter: p.get("q") ?? "",
    order: orders.includes(order) ? order : "",
    health: p.has("health")
      ? statuses.filter((s) => p.getAll("health").includes(s))
      : statuses,
    tab: tab && ((page === 6 && ["quality", "tokens"].includes(tab)) ||
      (page === 1 && focus && tabs.some(([name]) => name === tab)))
      ? tab : "overview",
    version: readQuestionVersion(p),
    statsVersion: readQuestionVersion(p, "statsVersion"),
    status:
      (page === 3 || (page === 1 && focus)) && Object.hasOwn(verdicts, status)
        ? status
        : "",
    run: Number.isSafeInteger(run) && run > 0 ? run : undefined,
    model: page === 8 ? (p.get("model") ?? "") : "",
  };
}

export function useNavigation<H extends string>(
  statuses: H[],
  tabs: readonly (readonly [string, string])[],
  manual: boolean | undefined,
  range: { selection: Selection; set: (v: Selection) => void },
  loadRun: (id: number) => Promise<Run>,
  onError: (message: string) => void,
  dismiss: () => void,
) {
  const [start] = useState(() => readRoute(statuses, tabs));
  const [page, setPage] = useState(start.page),
    [focus, setFocus] = useState(start.focus),
    [filter, search] = useState(start.filter),
    [health, setHealth] = useState(start.health),
    [ordering, setOrder] = useState(start.order),
    [initialTab, setInitialTab] = useState(start.tab),
    [historyVersion, setHistoryVersion] = useState(start.version),
    [statsVersion, setStatsVersion] = useState(start.statsVersion),
    [verdict, setVerdict] = useState(start.status),
    [model, setModel] = useState(start.model),
    [selected, select] = useState<Run>(),
    [runId, link] = useState(start.run);
  const order = ordering || (manual ? "manual" : "priority");
  const scroll = useRef<number | undefined>(undefined);
  const ready = manual !== undefined;
  function show(r?: Run) {
    select(r);
    link(r?.id);
  }
  useEffect(() => {
    if (!ready) {
      select(undefined);
      return;
    }
    if (!runId || selected?.id === runId) return;
    let alive = true;
    loadRun(runId)
      .then((r) => {
        if (alive) select(r);
      })
      .catch((e) => {
        if (alive) {
          link(undefined);
          onError(String(e));
        }
      });
    return () => {
      alive = false;
    };
  }, [ready, runId]);
  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    function restore() {
      const r = readRoute(statuses, tabs);
      scroll.current = window.history.state?.scroll ?? 0;
      dismiss();
      select(undefined);
      link(r.run);
      setPage(r.page);
      setFocus(r.focus);
      setInitialTab(r.tab);
      setHistoryVersion(r.version);
      setStatsVersion(r.statsVersion);
      setVerdict(r.status);
      setModel(r.model);
      setOrder(r.order);
      search(r.filter);
      setHealth(r.health);
      range.set(r.range);
    }
    window.addEventListener("popstate", restore);
    return () => {
      window.removeEventListener("popstate", restore);
      window.history.scrollRestoration = previous;
    };
  }, []);
  useLayoutEffect(() => {
    if (!ready) return;
    const p = new URLSearchParams();
    if (page) p.set("page", pages[page]);
    if (focus) p.set("monitor", focus);
    if (((focus && page === 1) || page === 6) && initialTab !== "overview")
      p.set("tab", initialTab);
    if (runId) p.set("run", String(runId));
    if (page === 8 && model) p.set("model", model);
    if (page <= 1) {
      if (filter) p.set("q", filter);
      if (ordering) p.set("order", ordering);
      if (!health.length) p.set("health", "");
      else if (health.length !== statuses.length)
        health.forEach((s) => p.append("health", s));
    }
    setQuestionVersion(p, historyVersion);
    if (statsVersion !== currentVersion) p.set("statsVersion", statsVersion);
    if (verdict) p.set("status", verdict);
    const s = range.selection;
    if (s.kind !== "week") p.set("range", s.kind);
    if (s.kind === "custom") {
      p.set("from", String(s.from));
      p.set("to", String(s.to));
    }
    const url =
      location.pathname + (p.size ? "?" + p.toString() : "") + location.hash;
    if (url !== location.pathname + location.search + location.hash)
      window.history.replaceState(window.history.state, "", url);
    if (scroll.current !== undefined) {
      window.scrollTo(0, scroll.current);
      scroll.current = undefined;
    }
  }, [
    ready,
    page,
    focus,
    initialTab,
    filter,
    health,
    ordering,
    historyVersion,
    statsVersion,
    verdict,
    model,
    range.selection,
    runId,
  ]);

  function go(
    i: number,
    id = "",
    options: { status?: string; model?: string } = {},
  ) {
    if (page !== i || focus !== id) {
      const h = window.history;
      h.replaceState({ ...h.state, scroll: window.scrollY }, "");
      h.pushState(
        { fromList: page <= 1 && !focus && i === 1 && !!id },
        "",
        location.href,
      );
    }
    window.scrollTo(0, 0);
    setPage(i);
    setFocus(id);
    setInitialTab("overview");
    show(undefined);
    setHistoryVersion(allVersions);
    setVerdict(options.status ?? "");
    setModel(options.model ?? "");
  }
  function backToList() {
    if (window.history.state?.fromList) window.history.back();
    else go(1);
  }
  return {
    page,
    focus,
    setFocus,
    initialTab,
    setInitialTab,
    health,
    setHealth,
    filter,
    search,
    order,
    setOrder,
    historyVersion,
    setHistoryVersion,
    statsVersion,
    setStatsVersion,
    verdict,
    setVerdict,
    model,
    setModel,
    selected,
    show,
    go,
    backToList,
  };
}
