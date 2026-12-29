import { useEffect, useRef, useState } from "react";
import { Line } from "react-chartjs-2";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
} from "chart.js";

import { Breadcrumbs } from "../components/Breadcrumbs";
import type { Crumb } from "../components/Breadcrumbs";
import MicroIterChart, { type MicroIter } from "./MicroIterChart";
import ConstraintsChart, { type AddedConstraints } from "./ConstraintsChart";
import HeatmapChart from "./HeatmapChart";
import type { HeatSource } from "./heatmapColor";
import IterationHeatmapChart, { masterIterations } from "./IterationHeatmapChart";
import SubTimesChart from "./SubTimesChart";
import CumulativeCutsChart from "./CumulativeCutsChart";
import MasterTimesChart, { type MasterTime } from "./MasterTimesChart";
import SubValuesChart, { type SubproblemValue } from "./SubValuesChart";
import { ResetZoomButton, useChartZoom } from "./zoom";

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Title, Tooltip, Legend);

export const API = `http://${process.env.OTTO_NODE_ADDR}/benders`;

interface PlotData {
  iteration: number[];
  lb: number[];
  ub: number[];
  best_ub: number[];
}

type Tab = "convergence" | "subproblems" | "master-times";
type SubView = "micro-iterations" | "sub-times" | "constraints" | "heatmap" | "values";
type HeatMode = "per-iteration" | "per-subproblem";
const TABS: { id: Tab; label: string }[] = [
  { id: "convergence", label: "Convergence" },
  { id: "subproblems", label: "Subproblems" },
  { id: "master-times", label: "Master" },
];
const SUB_VIEWS: { id: SubView; label: string }[] = [
  { id: "micro-iterations", label: "Micro-iterations" },
  { id: "sub-times", label: "Subproblem times" },
  { id: "constraints", label: "Constraints" },
  { id: "heatmap", label: "Heatmap" },
  { id: "values", label: "Values" },
];
const HEAT_MODES: { id: HeatMode; label: string }[] = [
  { id: "per-iteration", label: "Common per iteration" },
  { id: "per-subproblem", label: "Common per subproblem" },
];

// projectId: the otto project whose folder holds the saves.
// saveName: file chosen on the landing page; Save and Load use it, and the server auto-saves to it.
// loadName: when set, the view opens on that saved snapshot instead of following a live run.
// experimentPath: same, for a JSON file of .experiments (opened from Files in the sidebar);
// read-only, so Save and Load are hidden.
export default function BendersRun({
  projectId,
  crumbs,
  saveName,
  fromNewRun,
  loadName,
  experimentPath,
}: {
  projectId: string;
  crumbs: Crumb[];
  saveName: string;
  fromNewRun: boolean;
  loadName?: string;
  experimentPath?: string;
}) {
  const [data, setData] = useState<PlotData>({ iteration: [], lb: [], ub: [], best_ub: [] });
  const [tab, setTab] = useState<Tab>("convergence");
  const [subNames, setSubNames] = useState<string[]>([]);
  const [subView, setSubView] = useState<SubView>("micro-iterations");
  const [heatMode, setHeatMode] = useState<HeatMode>("per-iteration");
  const [heatSource, setHeatSource] = useState<HeatSource>("all");
  const [selectedSub, setSelectedSub] = useState<string | null>(null);
  // null = follow the latest master iteration as new ones arrive
  const [selectedIter, setSelectedIter] = useState<number | null>(null);
  const zoom = useChartZoom();
  // Convergence curves hidden via the legend; the y axis rescales to the visible ones only.
  const [hiddenSeries, setHiddenSeries] = useState<Record<string, boolean>>({});
  const [microIters, setMicroIters] = useState<MicroIter[]>([]);
  const [masterTimes, setMasterTimes] = useState<MasterTime[]>([]);
  const [addedCuts, setAddedCuts] = useState<number[]>([]);
  const [subValues, setSubValues] = useState<SubproblemValue[][]>([]);
  const [addedConstraints, setAddedConstraints] = useState<AddedConstraints[]>([]);

  const stopPolling = useRef<() => void>(() => {});
  const [status, setStatus] = useState<string | null>(null);

  const save = async () => {
    try {
      const res = await fetch(`${API}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: projectId, name: saveName }),
      });
      const json = await res.json();
      setStatus(res.ok ? "Saved" : (json.error ?? "Save failed"));
    } catch {
      setStatus("Save failed: server not reachable");
    }
  };

  const load = async (name: string = saveName) => {
    try {
      const res = experimentPath
        ? await fetch(`${API}/experiment?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(experimentPath)}`)
        : await fetch(`${API}/load`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ project: projectId, name }),
          });
      const json = await res.json();
      if (!res.ok) return setStatus(json.error ?? "Load failed");
      stopPolling.current(); // the loaded snapshot is final: stop live streams
      setData(json.data);
      setSubNames(json.subproblemNames);
      setSelectedSub(json.subproblemNames[0] ?? null);
      setMicroIters(json.microIters);
      setMasterTimes(json.masterTimes);
      setAddedCuts(json.addedCuts ?? []);
      setSubValues(json.subproblemValues ?? []);
      setAddedConstraints(json.addedConstraints);
      setStatus("Loaded");
    } catch {
      setStatus("Load failed: server not reachable");
    }
  };

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), 3000);
    return () => clearTimeout(t);
  }, [status]);

  // Skip first iteration
  const skip = 1;
  const iterations = data.iteration.slice(skip);
  const ub = data.ub.slice(skip);
  const lb = data.lb.slice(skip);
  const bestUb = data.best_ub.slice(skip);

  useEffect(() => {
    let cancelled = false;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // The server flags the end of the algorithm on every response (POST /end). The flag is
    // only set after all data was posted, so the response carrying it is the last one needed.
    const isEnded = (res: Response) => res.headers.get("X-Ended") === "true";

    // UB/LB stream: runs for the lifetime of the page, independent of the subproblem fetch.
    const pollData = async () => {
      while (!cancelled) {
        try {
          const res = await fetch(`${API}/data`);
          const json: PlotData = await res.json();
          if (!cancelled) setData(json);
          if (isEnded(res)) return;
        } catch {
          // server not reachable, retry on next tick
        }
        await sleep(500);
      }
    };

    // Subproblem names: polled every 5 ms, ends as soon as they are received.
    const pollSubproblems = async () => {
      while (!cancelled) {
        try {
          const res = await fetch(`${API}/set`);
          const names: string[] = await res.json();
          if (names.length) {
            if (!cancelled) {
              setSubNames(names);
              setSelectedSub((cur) => cur ?? names[0]);
            }
            return;
          }
          if (isEnded(res)) return;
        } catch {
          // server not reachable, retry on next tick
        }
        await sleep(5);
      }
    };

    // Incremental stream of one list: only the records after the ones received are fetched and
    // appended to state, so it survives tab/subproblem switches. Payloads of added constraints
    // can be large, so that list is polled less often.
    const pollList = async <T,>(route: string, append: (items: T[]) => void, every: number) => {
      let received = 0;
      while (!cancelled) {
        try {
          const res = await fetch(`${API}/${route}?since=${received}`);
          const json: { total: number; items: T[] } = await res.json();
          if (!cancelled && json.items.length) {
            received += json.items.length;
            append(json.items);
          }
          if (isEnded(res)) return;
        } catch {
          // server not reachable, retry on next tick
        }
        await sleep(every);
      }
    };

    // Page load/refresh starts a fresh graph: clear server-side data, then start all
    // streams independently (none waits for another).
    // A reload triggered by a new run (POST /set) must keep the server state it just received.
    const events = new EventSource(`${API}/events`);
    events.addEventListener("new-run", () => {
      sessionStorage.setItem("bendersSkipReset", "1");
      window.location.reload();
    });

    if (loadName || experimentPath) {
      // Opened from the Load page or from Files: show the snapshot, no live streams.
      void load(loadName);
      return () => {
        cancelled = true;
        events.close();
      };
    }

    (fromNewRun ? Promise.resolve() : fetch(`${API}/reset`, { method: "POST" }))
      .catch(() => {})
      .then(() => {
        if (cancelled) return;
        void pollData();
        void pollSubproblems();
        void pollList<MicroIter>("micro_iter", (items) => setMicroIters((cur) => cur.concat(items)), 300);
        void pollList<MasterTime>("master_times", (items) => setMasterTimes((cur) => cur.concat(items)), 300);
        void pollList<number>("added_cuts", (items) => setAddedCuts((cur) => cur.concat(items)), 300);
        void pollList<SubproblemValue[]>("subproblems_values", (items) => setSubValues((cur) => cur.concat(items)), 300);
        void pollList<AddedConstraints>("added_constraints", (items) => setAddedConstraints((cur) => cur.concat(items)), 1000);
      });

    stopPolling.current = () => {
      cancelled = true;
    };
    return () => {
      cancelled = true;
      events.close();
    };
  }, []);

  const isView = (v: SubView) => tab === "subproblems" && subView === v;
  const showSidebar =
    (isView("micro-iterations") || isView("constraints") || isView("values") || (isView("heatmap") && heatMode === "per-iteration")) &&
    subNames.length > 0;
  const heatIters = masterIterations(addedConstraints);
  const currentIter = selectedIter ?? heatIters[heatIters.length - 1] ?? null;
  const showIterSidebar = isView("heatmap") && heatMode === "per-subproblem" && heatIters.length > 0;

  const series = [
    { label: "UB", data: ub, color: "#e74c3c" },
    { label: "LB", data: lb, color: "#2e86de" },
    { label: "Best UB", data: bestUb, color: "#27ae60" },
  ];
  const visibleValues = series.filter((x) => !hiddenSeries[x.label]).flatMap((x) => x.data);
  const yMin = visibleValues.length ? Math.min(...visibleValues) : undefined;
  const yMax = visibleValues.length ? Math.max(...visibleValues) : undefined;
  const yPad = yMin !== undefined && yMax !== undefined ? ((yMax - yMin) || Math.abs(yMax) || 1) * 0.05 : 0;

  const waiting = (text: string) => (
    <p className="page-status" role="status">
      <span className="spinner" aria-hidden="true" />
      {text}
    </p>
  );

  return (
    <div className="workbench bd-run">
      <div className="workbench-header">
        <Breadcrumbs items={crumbs} />
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" className="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="workbench-actions">
          {status && <span className="bd-status">{status}</span>}
          {!experimentPath && (
            <>
              <button className="btn btn-sm" onClick={() => void save()}>
                Save
              </button>
              <button className="btn btn-sm" onClick={() => void load()}>
                Load
              </button>
            </>
          )}
        </div>
      </div>

      <div className="workbench-body">
        {showSidebar && (
          <div className="workbench-sidebar bd-sidebar">
            {subNames.map((name) => (
              <button
                key={name}
                className="list-row"
                aria-current={selectedSub === name}
                onClick={() => setSelectedSub(name)}
                title={name}
              >
                <span className="list-row-title">{name}</span>
              </button>
            ))}
          </div>
        )}

        {showIterSidebar && (
          <div className="workbench-sidebar bd-sidebar">
            {[...heatIters].reverse().map((it) => (
              <button
                key={it}
                className="list-row"
                aria-current={currentIter === it}
                onClick={() => setSelectedIter(it === heatIters[heatIters.length - 1] ? null : it)}
              >
                <span className="list-row-title">Iteration {it}</span>
              </button>
            ))}
          </div>
        )}

        <div className="bd-main">
          <div className="card bd-chart" style={{ display: tab === "convergence" ? undefined : "none" }}>
            <div style={{ position: "relative", width: "100%", height: "100%" }}>
              <ResetZoomButton onClick={zoom.reset} />
              <Line
                ref={zoom.chartRef as never}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  animation: false,
                  plugins: {
                    legend: {
                      position: "top",
                      onClick: (_e, item) => {
                        const label = item.text;
                        // drop the zoomed y range so the axis refits the remaining curves
                        zoom.saved.current = { ...zoom.saved.current, y: undefined };
                        setHiddenSeries((h) => ({ ...h, [label]: !h[label] }));
                      },
                    },
                    zoom: zoom.plugin,
                  },
                  scales: {
                    x: { title: { display: true, text: "Iteration" }, border: { display: true, color: "#888" }, grid: { color: "#f0f0f0" }, min: zoom.saved.current.x?.min, max: zoom.saved.current.x?.max },
                    y: {
                      title: { display: true, text: "Value" },
                      border: { display: true, color: "#888" },
                      grid: { color: "#f0f0f0" },
                      beginAtZero: !visibleValues.length,
                      min: zoom.saved.current.y?.min ?? (yMin !== undefined ? yMin - yPad : undefined),
                      max: zoom.saved.current.y?.max ?? (yMax !== undefined ? yMax + yPad : undefined),
                    },
                  },
                }}
                data={{
                  labels: iterations,
                  datasets: series.map((x) => ({
                    label: x.label,
                    data: x.data,
                    borderColor: x.color,
                    borderWidth: 2,
                    pointRadius: 2,
                    fill: false,
                    tension: 0.2,
                    hidden: !!hiddenSeries[x.label],
                  })),
                }}
              />
            </div>
          </div>

          {tab === "subproblems" && (
            <div className="segmented bd-toolbar">
              {SUB_VIEWS.map((v) => (
                <button key={v.id} className="segmented-item" aria-pressed={subView === v.id} onClick={() => setSubView(v.id)}>
                  {v.label}
                </button>
              ))}
            </div>
          )}

          {isView("micro-iterations") &&
            (subNames.length === 0 || !selectedSub ? (
              waiting("Waiting for subproblems…")
            ) : (
              <div className="card bd-chart">
                <MicroIterChart items={microIters} addedItems={addedConstraints} sub={selectedSub} />
              </div>
            ))}

          {isView("sub-times") && (
            <div className="card bd-chart">
              <SubTimesChart items={microIters} subNames={subNames} />
            </div>
          )}

          {tab === "master-times" && (
            <>
              <div className="card bd-chart">
                <MasterTimesChart items={masterTimes} />
              </div>
              <div className="card bd-chart">
                <CumulativeCutsChart items={addedCuts} />
              </div>
            </>
          )}

          {isView("constraints") &&
            (subNames.length === 0 || !selectedSub ? (
              waiting("Waiting for subproblems…")
            ) : (
              <div className="card bd-chart">
                <ConstraintsChart items={addedConstraints} microItems={microIters} sub={selectedSub} />
              </div>
            ))}

          {isView("values") &&
            (subNames.length === 0 || !selectedSub ? (
              waiting("Waiting for subproblems…")
            ) : (
              <div className="card bd-chart">
                <SubValuesChart items={subValues} sub={selectedSub} />
              </div>
            ))}

          {isView("heatmap") && (
            <>
              <div className="bd-toolbar">
                <div className="segmented">
                  {HEAT_MODES.map((m) => (
                    <button key={m.id} className="segmented-item" aria-pressed={heatMode === m.id} onClick={() => setHeatMode(m.id)}>
                      {m.label}
                    </button>
                  ))}
                </div>
                <div className="segmented">
                  {(["all", "active"] as const).map((src) => (
                    <button key={src} className="segmented-item" aria-pressed={heatSource === src} onClick={() => setHeatSource(src)}>
                      {src === "all" ? "All" : "Active"}
                    </button>
                  ))}
                </div>
              </div>

              {heatMode === "per-iteration" &&
                (subNames.length === 0 || !selectedSub ? (
                  waiting("Waiting for subproblems…")
                ) : (
                  <div className="card bd-chart">
                    <HeatmapChart items={addedConstraints} sub={selectedSub} source={heatSource} />
                  </div>
                ))}

              {heatMode === "per-subproblem" &&
                (currentIter === null ? (
                  waiting("Waiting for added constraints…")
                ) : (
                  <div className="card bd-chart">
                    <IterationHeatmapChart items={addedConstraints} iter={currentIter} source={heatSource} />
                  </div>
                ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
