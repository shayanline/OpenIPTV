import { androidCommand, subscribeAndroid } from "./android";
import type { Fit, PlaybackStats, PlayerEvent } from "./player";

let nextSession = 0;

/** Native state is pushed once a second, so getters never block the WebView thread. */
export class AndroidPlayer {
  private session = 0;
  private unsubscribe: (() => void) | null = null;
  private position: number | null = null;
  private duration: number | null = null;
  private stats: PlaybackStats = { engine: "Media3", switches: 0 };

  constructor(private emit: (event: PlayerEvent) => void) {}

  play(url: string, fit: Fit, mode: "live" | "finite", startSeconds: number): void {
    this.session = ++nextSession;
    this.position = null;
    this.duration = null;
    this.stats = { engine: "Media3", switches: 0 };
    this.unsubscribe ??= subscribeAndroid((message) => {
      if (message.session !== this.session) return;
      if (message.type === "state") {
        this.position = numeric(message.position);
        this.duration = numeric(message.duration);
        const stats = message.stats;
        if (stats && typeof stats === "object") {
          this.stats = { ...(stats as PlaybackStats), engine: "Media3" };
        }
      } else if (message.type === "player") {
        if (message.event === "error" && typeof message.code === "string") {
          this.emit({ type: "error", code: message.code, warmKind: null });
        } else if (message.event === "buffering") {
          this.emit({ type: "buffering-start" });
        } else if (
          message.event === "playing" ||
          message.event === "ended"
        ) {
          this.emit({ type: message.event });
        }
      }
    });
    androidCommand({ action: "play", session: this.session, url, fit, mode, startSeconds });
  }

  command(action: string, values: Record<string, unknown> = {}): void {
    androidCommand({ action, session: this.session, ...values });
  }

  stop(): void {
    if (this.session) this.command("stop");
    this.session = 0;
    this.position = null;
    this.duration = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  getPosition(): number | null {
    return this.position;
  }

  isActive(): boolean {
    return this.session !== 0;
  }

  getDuration(): number | null {
    return this.duration;
  }

  seek(seconds: number): void {
    this.position = seconds;
    this.command("seek", { seconds });
  }

  getStats(): PlaybackStats {
    return this.stats;
  }
}

const numeric = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
