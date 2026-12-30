export class LoadQueue<T> {
  private wanted: { key: string; pri: number; item: T }[] = [];
  private running = new Set<string>();

  /** run: load one item (it keeps its own result); max: how many at once (their network waits overlap). */
  constructor(private run: (item: T) => Promise<unknown>, private max = 1) {}

  /** This frame's wants, lower pri first (those already loaded or loading are left out by the caller or skipped). */
  want(list: { key: string; pri: number; item: T }[]) {
    this.wanted = list.filter(w => !this.running.has(w.key)).sort((a, b) => a.pri - b.pri);
    this.pump();
  }

  get busy(): boolean { return this.running.size > 0 || this.wanted.length > 0; }

  private pump() {
    while (this.running.size < this.max && this.wanted.length) {
      const w = this.wanted.shift()!;
      if (this.running.has(w.key)) continue;
      this.running.add(w.key);
      this.run(w.item).catch(err => console.error(err)).finally(() => {
        this.running.delete(w.key);
        setTimeout(() => this.pump(), 0);   // the page draws between two jobs
      });
    }
  }
}

/** A pause of one task: the page can draw a frame before the next step. */
export const nextTask = () => new Promise<void>(r => setTimeout(r, 0));
