import { useMemo } from "react";
import { Line } from "react-chartjs-2";
import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend } from "chart.js";
import { ResetZoomButton, useChartZoom } from "./zoom";

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend);

// [sub_name, master_value_approx, sub_value], as posted to /subproblems_values.
export type SubproblemValue = [string, number, number];

// Master approximation vs. subproblem value of one subproblem across Benders iterations;
// `items[i]` holds the tuples of iteration i+1. Iterations without this subproblem leave a gap.
export default function SubValuesChart({ items, sub }: { items: SubproblemValue[][]; sub: string }) {
  const zoom = useChartZoom();
  const { master, value } = useMemo(() => {
    const master: (number | null)[] = [];
    const value: (number | null)[] = [];
    for (const iter of items) {
      const t = iter.find((x) => x[0] === sub);
      master.push(t ? t[1] : null);
      value.push(t ? t[2] : null);
    }
    return { master, value };
  }, [items, sub]);

  if (!items.length) {
    return <div style={{ color: "#777", fontSize: 14 }}>Waiting for subproblem values…</div>;
  }

  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <ResetZoomButton onClick={zoom.reset} />
      <Line
        ref={zoom.chartRef as never}
        options={{
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          spanGaps: false,
          plugins: { legend: { position: "top" }, title: { display: true, text: sub }, zoom: zoom.plugin },
          scales: {
            x: { title: { display: true, text: "Benders iteration" }, grid: { color: "#f0f0f0" }, min: zoom.saved.current.x?.min, max: zoom.saved.current.x?.max },
            y: { title: { display: true, text: "Value" }, grid: { color: "#f0f0f0" }, min: zoom.saved.current.y?.min, max: zoom.saved.current.y?.max },
          },
        }}
        data={{
          labels: items.map((_, i) => i + 1),
          datasets: [
            { label: "Master value approx", data: master, borderColor: "#2e86de", borderWidth: 2, pointRadius: 2, fill: false },
            { label: "Subproblem value", data: value, borderColor: "#e74c3c", borderWidth: 2, pointRadius: 2, fill: false },
          ],
        }}
      />
    </div>
  );
}
