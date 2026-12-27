export class ConnectionTracker {
  private counts = new Map<string, number>();

  get(backendId: string): number {
    return this.counts.get(backendId) ?? 0;
  }

  // Returns a release function that only counts once, however often it is called
  acquire(backendId: string): () => void {
    this.counts.set(backendId, this.get(backendId) + 1);
    let released = false;

    return () => {
      if (released) return;
      released = true;
      this.counts.set(backendId, this.get(backendId) - 1);
    };
  }
}
