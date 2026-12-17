export interface PreparedPlayback {
  ready: Promise<void>;
  align(): Promise<boolean>;
  commit(): void;
  dispose(): void;
}

/** One replacement may prepare while the current decoder remains untouched. */
export class PlaybackHandover {
  private pending: { playback: PreparedPlayback; timeout: number } | null = null;

  constructor(private readonly failed: () => void) {}

  get preparing(): boolean {
    return this.pending !== null;
  }

  prepare(create: () => PreparedPlayback | null): boolean {
    this.cancel();
    let playback: PreparedPlayback | null;
    try {
      playback = create();
    } catch {
      return false;
    }
    if (!playback) return false;
    const request = {
      playback,
      timeout: window.setTimeout(() => this.reject(request), 15_000),
    };
    this.pending = request;
    void playback.ready
      .then(async () => {
        if (this.pending !== request) return;
        if (!(await playback.align())) {
          this.reject(request);
          return;
        }
        if (this.pending !== request) return;
        this.pending = null;
        window.clearTimeout(request.timeout);
        try {
          playback.commit();
        } catch {
          playback.dispose();
          this.failed();
        }
      })
      .catch(() => this.reject(request));
    return true;
  }

  cancel(): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    window.clearTimeout(pending.timeout);
    pending.playback.dispose();
  }

  private reject(request: NonNullable<PlaybackHandover["pending"]>): void {
    if (this.pending !== request) return;
    this.cancel();
    this.failed();
  }
}
