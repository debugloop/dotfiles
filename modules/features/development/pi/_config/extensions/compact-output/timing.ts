export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

export class ThinkingClock {
  private startedAt: number | undefined;
  milliseconds = 0;

  start(): void {
    this.startedAt ??= Date.now();
  }

  /** Thinking so far, including a block that is still open. */
  elapsed(): number {
    return this.milliseconds + (this.startedAt === undefined ? 0 : Math.max(0, Date.now() - this.startedAt));
  }

  close(): void {
    if (this.startedAt === undefined) return;
    this.milliseconds += Math.max(0, Date.now() - this.startedAt);
    this.startedAt = undefined;
  }
}

export class CallClock {
  private startedAt: number | undefined;
  private finishedAt: number | undefined;
  private shownSeconds = 0;

  finish(): void {
    this.finishedAt ??= Date.now();
  }

  text(partial: boolean, recorded: number | undefined): string {
    this.startedAt ??= Date.now();
    const measured = Math.max(
      0,
      (this.finishedAt ?? Date.now()) - this.startedAt,
    );
    const milliseconds =
      !partial && recorded !== undefined && Number.isFinite(recorded)
        ? Math.max(0, recorded)
        : measured;
    if (!partial && milliseconds < 1000) return `${Math.round(milliseconds)}ms`;
    const seconds = Math.round(milliseconds / 1000);
    if (!partial) return duration(seconds);
    this.shownSeconds = Math.max(this.shownSeconds, seconds);
    return duration(this.shownSeconds);
  }
}

export class Ticker {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private target: object | undefined;

  watch(target: object, invalidate: () => void): void {
    if (this.target === target && this.timer !== undefined) return;
    this.stop();
    this.target = target;
    const tick = (): void => {
      if (this.target !== target) return;
      invalidate();
      if (this.target === target) {
        this.timer = setTimeout(tick, 1000);
        this.timer.unref();
      }
    };
    this.timer = setTimeout(tick, 1000);
    this.timer.unref();
  }

  stop(target?: object): void {
    if (target !== undefined && this.target !== target) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.target = undefined;
  }
}
