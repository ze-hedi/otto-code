/**
 * Files claimed by running agents, so two of them don't edit the same file.
 * Owners are paths like "main" and "main/worker#call1": an agent and its own subagents never block each other.
 */
export class FileLocks {
  private owners = new Map<string, string>();

  /** Claims an absolute path for owner; returns the other holder if it is taken. */
  claim(path: string, owner: string): string | undefined {
    const holder = this.owners.get(path);
    if (holder && !related(holder, owner)) return holder;
    // The outer agent keeps the claim: it outlives its subagents.
    if (!holder || holder.startsWith(`${owner}/`)) this.owners.set(path, owner);
  }

  /** Releases owner's files and those of its subagents. */
  releaseAll(owner: string): void {
    for (const [path, holder] of this.owners) if (holder === owner || holder.startsWith(`${owner}/`)) this.owners.delete(path);
  }
}

const related = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
