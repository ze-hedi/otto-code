import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";

const blue = "#5b9cf5";
const gold = "#dfb65e";
const dash = "#6b7280";
const track = "#2b3140";

const title = [
  "**    **                  **          ******              **",
  "***  ***   ****   ** ***             **        ****       **   ****",
  "** ** **  **  **  ***     **  *****  **       **  **   *****  **  **",
  "**    **  ******  **      **         **       **  **  **  **  ******",
  "**    **  **      **      **         **       **  **  **  **  **",
  "**    **   ****   **      **          ******   ****    *****   ****",
];
// Columns of the title: "meri" ends before the dash, "code" starts after it.
const meriEnd = 28;
const codeStart = 37;
const letterColor = (x: number) => x < meriEnd ? blue : x < codeStart ? dash : gold;

// The orbit is a rounded track around the title, two cells away from it.
const titleWidth = Math.max(...title.map(line => line.length));
const width = titleWidth + 6;
const height = title.length + 2;
const titleLeft = 3;

type Cell = { x: number; y: number; vertical: boolean };
/** The track clockwise from the top-left corner. Side cells appear twice: a cell is twice as tall as it is wide, so comets keep one speed. */
const orbit: Cell[] = [
  ...Array.from({ length: width - 1 }, (_, x) => ({ x, y: 0, vertical: false })),
  ...Array.from({ length: height - 1 }, (_, y) => [{ x: width - 1, y, vertical: true }, { x: width - 1, y, vertical: true }]).flat(),
  ...Array.from({ length: width - 1 }, (_, x) => ({ x: width - 1 - x, y: height - 1, vertical: false })),
  ...Array.from({ length: height - 1 }, (_, y) => [{ x: 0, y: height - 1 - y, vertical: true }, { x: 0, y: height - 1 - y, vertical: true }]).flat(),
];

const tail = 14;
// Two comets on opposite sides of the orbit: one in each half's colour.
const comets = [{ offset: 0, color: blue }, { offset: Math.floor(orbit.length / 2), color: gold }];

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hex = (color: Rgb) => `#${color.map(value => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
const mix = (from: string, to: string, amount: number) => {
  const [a, b] = [rgb(from), rgb(to)];
  return hex(a.map((value, i) => value + (b[i] - value) * amount) as Rgb);
};

function trackChar(x: number, y: number): string {
  if (y === 0) return x === 0 ? "╭" : x === width - 1 ? "╮" : "─";
  if (y === height - 1) return x === 0 ? "╰" : x === width - 1 ? "╯" : "─";
  return "│";
}

export type Segment = { text: string; color: string };

/** One frame of the banner: rows of coloured runs. Exported for tests. */
export function bannerFrame(tick: number): Segment[][] {
  // How bright each track cell is, and in which comet's colour.
  const lit = new Map<string, { glow: number; color: string; head: boolean }>();
  const heads: { x: number; y: number; color: string }[] = [];
  for (const comet of comets) {
    const at = (tick + comet.offset) % orbit.length;
    heads.push({ ...orbit[at], color: comet.color });
    for (let step = tail; step >= 0; step--) {
      const cell = orbit[(at - step + orbit.length) % orbit.length];
      const key = `${cell.x},${cell.y}`;
      const glow = (1 - step / (tail + 1)) ** 1.6;
      if ((lit.get(key)?.glow ?? 0) <= glow) lit.set(key, { glow, color: comet.color, head: step === 0 });
    }
  }
  const rows: Segment[][] = [];
  for (let y = 0; y < height; y++) {
    const cells: Segment[] = [];
    for (let x = 0; x < width; x++) {
      const onTrack = y === 0 || y === height - 1 || x === 0 || x === width - 1;
      if (onTrack) {
        const light = lit.get(`${x},${y}`);
        const base = trackChar(x, y);
        if (!light) cells.push({ text: base, color: track });
        else if (light.head) cells.push({ text: "●", color: mix(light.color, "#ffffff", 0.55) });
        else {
          const heavy = light.glow > 0.35 && base !== "╭" && base !== "╮" && base !== "╰" && base !== "╯";
          const text = heavy ? (base === "│" ? "┃" : "━") : base;
          cells.push({ text, color: mix(track, light.color, light.glow) });
        }
        continue;
      }
      const column = x - titleLeft;
      const char = title[y - 1][column] ?? " ";
      if (char === " ") {
        cells.push({ text: " ", color: track });
        continue;
      }
      // Letters near a comet catch its light; rows count double because cells are tall.
      const glow = Math.max(...heads.map(head => Math.max(0, 1 - Math.hypot(head.x - x, (head.y - y) * 2) / 9) ** 2));
      const color = letterColor(column);
      cells.push({ text: char, color: glow > 0 ? mix(color, "#ffffff", glow * 0.7) : color });
    }
    // Merge neighbours of one colour so a row is a handful of Text nodes.
    const runs: Segment[] = [];
    for (const cell of cells) {
      const last = runs.at(-1);
      if (last && last.color === cell.color) last.text += cell.text;
      else runs.push({ ...cell });
    }
    rows.push(runs);
  }
  return rows;
}

/** A full orbit takes about 15 s; it only ticks while the banner is on screen. */
const frameMs = 90;

export function Banner({ cwd, animate = true }: { cwd: string; animate?: boolean }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!animate) return;
    const timer = setInterval(() => setTick(previous => (previous + 1) % orbit.length), frameMs);
    return () => clearInterval(timer);
  }, [animate]);
  return <Box flexDirection="column" alignItems="center" borderStyle="single" borderColor="gray" paddingX={2} paddingY={1} marginBottom={1}>
    <Box flexDirection="column">
      {bannerFrame(tick).map((row, y) => <Text key={y} bold wrap="truncate">
        {row.map((segment, index) => <Text key={index} color={segment.color}>{segment.text}</Text>)}
      </Text>)}
    </Box>
    <Text color="gray">v0.1.0</Text>
    <Text> </Text>
    <Text color="gray">playground: {cwd}</Text>
  </Box>;
}
