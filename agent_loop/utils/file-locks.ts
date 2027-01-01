export type LockMode = "read" | "write";

// Parallel reads by the same agent each need their own release.
type Readers = Map<string, number>;

export class FileLocks {
  private holders = new Map<string, string | Readers>();

  /** Returns a blocking owner on conflict, otherwise holds the path until release. */
  claim(path: string, owner: string, mode: LockMode = "write"): string | undefined {
    const current = this.holders.get(path);
    if (typeof current === "string") return current;
    if (mode === "write") {
      if (current) return current.keys().next().value;
      this.holders.set(path, owner);
    } else {
      const readers = current ?? new Map<string, number>();
      readers.set(owner, (readers.get(owner) ?? 0) + 1);
      this.holders.set(path, readers);
    }
  }

  release(path: string, owner: string, mode: LockMode = "write"): void {
    const current = this.holders.get(path);
    if (mode === "write") {
      if (current === owner) this.holders.delete(path);
      return;
    }
    if (!(current instanceof Map)) return;
    const count = current.get(owner);
    if (!count) return;
    if (count === 1) current.delete(owner);
    else current.set(owner, count - 1);
    if (current.size === 0) this.holders.delete(path);
  }
}
