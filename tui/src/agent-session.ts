import type { AgentRuntime, ContextWindow } from "../../agent_loop/utils/runtime.js";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { applyEvent, compactionBlock, failRunningTools, type Exchange } from "./session.js";

/**
 * How the TUI names a live session: its agent's name, or "name (2)" once that agent already
 * has a session running, so two sessions of one agent stay apart in tabs and popups.
 */
export function sessionLabel(name: string, live: string[]): string {
  if (!live.includes(name)) return name;
  let nth = 2;
  while (live.includes(`${name} (${nth})`)) nth++;
  return `${name} (${nth})`;
}

/**
 * One loaded agent and its chat, kept outside React so it keeps running while another agent is on screen.
 * Every session owns its runtime, so one agent can have several of them running at once.
 * Only the selected session needs to send transcript updates to the TUI.
 */
export class AgentSession {
  completed: Exchange[];
  active: Exchange | null = null;
  status = "Ready";
  /** Epoch ms when the running turn started; null between turns. */
  startedAt: number | null = null;
  /** How long the last turn took, kept so the tab can still show it. */
  lastTurnMs: number | null = null;
  context: ContextWindow;
  /** Messages sent during a turn; the next one starts when the turn ends. */
  queue: string[] = [];
  private nextId: number;
  private readonly listeners = new Set<() => void>();
  private readonly statusListeners = new Set<() => void>();
  private idle = Promise.resolve();

  constructor(
    /** The agent card's name; every session of that agent shares it. */
    readonly name: string,
    /** Tells this session apart from the agent's other sessions; see sessionLabel. */
    readonly label: string,
    /** The agent card this session runs, so /sessions can list the files it could open. */
    readonly slot: number,
    readonly runtime: AgentRuntime,
    /** The settings shown in /agents; model and effort edits update them. */
    public settings: AgentSettings,
    /** The agent config file, when there is one, so /agents edits can be saved. */
    readonly configPath: string | undefined,
    readonly storagePath: string,
    initialExchanges: Exchange[] = [],
    /** Runs after every turn, before starting the next queued message. */
    private readonly onTurnEnd?: () => void,
  ) {
    this.completed = initialExchanges;
    this.nextId = initialExchanges.length;
    this.context = runtime.getContextWindow();
  }

  get running(): boolean {
    return this.active !== null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Turn boundaries, queue changes and settings, without streamed content. */
  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Call after changing the runtime's model or effort so the view picks it up. */
  changed(): void {
    for (const listener of this.statusListeners) listener();
    this.notifyView();
  }

  private notifyView(): void {
    for (const listener of this.listeners) listener();
  }

  /** Starts a turn, or queues the message while one is running. */
  send(message: string): void {
    if (this.running) {
      this.queue = [...this.queue, message];
      this.changed();
    } else this.start(message);
  }

  /** Stops the current turn; returns the queued messages instead of running them. */
  cancel(): string[] {
    const pending = this.queue;
    this.queue = [];
    if (this.running) {
      this.status = "Cancelling…";
      this.runtime.abort(new Error("Cancelled"));
    }
    this.changed();
    return pending;
  }

  /** Cancels and waits until the turn has ended. */
  async stop(): Promise<void> {
    this.cancel();
    await this.idle;
  }

  private update(exchange: Exchange) {
    this.active = exchange;
    this.notifyView();
  }

  private start(message: string) {
    const compact = message === "/compact" || message.startsWith("/compact ");
    this.active = { id: ++this.nextId, prompt: message, blocks: [] };
    this.startedAt = Date.now();
    this.status = compact ? "Compacting…" : "Thinking…";
    this.changed();
    this.idle = this.run(message, compact);
  }

  private async run(message: string, compact: boolean) {
    try {
      if (compact) {
        const result = await this.runtime.compact(message.slice("/compact".length).trim() || undefined);
        this.context = this.runtime.getContextWindow();
        this.update({ ...this.active!, blocks: [result ? compactionBlock(0, result) : { kind: "notice", text: "Nothing to compact yet" }] });
      } else await this.runtime.chat(message, event => {
        if (event.type === "usage") {
          const { capacity } = this.context;
          const used = event.usage.context;
          this.context = { ...this.context, used, estimated: false,
            remaining: capacity === undefined ? undefined : Math.max(0, capacity - used),
            utilizationPercent: capacity === undefined ? undefined : 100 * used / capacity };
        }
        if (event.type === "tool_execution_start") this.status = `Running ${event.call.name}…`;
        if (event.type === "thinking") this.status = "Thinking…";
        if (event.type === "text") this.status = "Responding…";
        this.update(applyEvent(this.active!, event));
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const failed = failRunningTools(this.active!, reason);
      this.update({ ...failed, blocks: [...failed.blocks, { kind: "notice", text: reason }] });
    } finally {
      this.onTurnEnd?.();
      // Read the clock before the next queued turn resets startedAt.
      this.lastTurnMs = this.startedAt === null ? null : Date.now() - this.startedAt;
      this.startedAt = null;
      this.context = this.runtime.getContextWindow();
      this.completed = [...this.completed, this.active!];
      this.active = null;
      this.status = "Ready";
      const [next, ...rest] = this.queue;
      this.queue = rest;
      if (next !== undefined) this.start(next);
      else this.changed();
    }
  }
}
