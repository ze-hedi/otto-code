/** Files claimed by agents of one parent, so parallel subagents don't edit the same file. */
export class FileLocks {
  private owners = new Map<string, string>();

  /** Claims an absolute path for owner; returns the other holder if it is taken. */
  claim(path: string, owner: string): string | undefined {
    const holder = this.owners.get(path);
    if (holder && holder !== owner) return holder;
    this.owners.set(path, owner);
  }

  releaseAll(owner: string): void {
    for (const [path, holder] of this.owners) if (holder === owner) this.owners.delete(path);
  }
}
