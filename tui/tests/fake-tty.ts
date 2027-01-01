import { EventEmitter } from "node:events";
import { stripVTControlCharacters } from "node:util";

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Room for ink's render, React's effects and the input parser between keystrokes. */
export const SETTLE_MS = 30;

/** The slice of a TTY stdin ink uses: readable, raw mode, ref/unref. */
export class FakeStdin extends EventEmitter {
  isTTY = true;
  rawMode: boolean | undefined;
  encoding: string | undefined;
  #queue: string[] = [];
  ref() { return this; }
  unref() { return this; }
  setEncoding(encoding: BufferEncoding) { this.encoding = encoding; return this; }
  setRawMode(enable: boolean) { this.rawMode = enable; return this; }
  read() { return this.#queue.shift() ?? null; }
  send(chunk: string) { this.#queue.push(chunk); this.emit("readable"); }
}

/** A TTY stdout that keeps the frames ink writes, so a test can read what is on screen. */
export class FakeStdout extends EventEmitter {
  isTTY = true;
  columns = 100;
  rows = 30;
  writes: string[] = [];
  write(chunk: string, callback?: (error?: Error | null) => void) {
    if (chunk) this.writes.push(chunk);
    if (typeof callback === "function") callback();
    return true;
  }
  /** The whole screen as last drawn; ink is rendered with `debug`, so every write is a full frame. */
  screen() {
    return stripVTControlCharacters(this.writes.at(-1) ?? "");
  }
}

/**
 * A fake terminal for a component that also talks to `process.stdin`/`process.stdout` itself
 * (SGR mouse reporting, click and wheel handlers). Keystrokes go through the stdin ink reads;
 * `click` calls the `data` handlers the component registered; ink never touches the real tty,
 * and every other write — the test runner's included — still reaches the process stdout.
 */
export class FakeTerminal {
  readonly stdin = new FakeStdin();
  readonly stdout = new FakeStdout();
  private readonly handlers = new Set<(chunk: Buffer | string) => void>();
  private readonly restore: () => void;

  constructor() {
    const write = process.stdout.write.bind(process.stdout);
    const on = process.stdin.on.bind(process.stdin);
    const off = process.stdin.off.bind(process.stdin);
    const handlers = this.handlers;
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      // SGR mouse mode is switched on and off with these; they belong to the terminal, not the test log.
      if (String(chunk).includes("\x1b[?100")) return true;
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;
    process.stdin.on = ((event: string, handler: (chunk: Buffer | string) => void) => {
      if (event === "data") handlers.add(handler);
      return process.stdin;
    }) as unknown as typeof process.stdin.on;
    process.stdin.off = ((event: string, handler: (chunk: Buffer | string) => void) => {
      if (event === "data") handlers.delete(handler);
      return process.stdin;
    }) as unknown as typeof process.stdin.off;
    this.restore = () => {
      process.stdout.write = write;
      process.stdin.on = on;
      process.stdin.off = off;
    };
  }

  /** One keypress: push it, then let ink, React and the parser catch up. */
  async press(keys: string) { this.stdin.send(keys); await sleep(SETTLE_MS); }
  async type(text: string) { for (const character of text) await this.press(character); }
  /** Where the text is on screen, as a 0-based column and row, or undefined when it is not drawn. */
  find(text: string): { column: number; row: number } | undefined {
    const lines = this.stdout.screen().split("\n");
    const row = lines.findIndex(line => line.includes(text));
    return row < 0 ? undefined : { column: lines[row].indexOf(text), row };
  }
  /** A left click at a 0-based column and row, as the mouse reports it. */
  click(column: number, row: number) {
    for (const handler of this.handlers) handler(`\x1b[<0;${column + 1};${row + 1}M`);
  }
  close() { this.restore(); }
}
