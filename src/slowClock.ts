/**
 * F-03: a tiny monotonic counter for "slow" data (universe/scan/factpack).
 * The UI refetches slow endpoints only when this value changes.
 */
export class SlowClock {
  private version = 0;

  bump(): number {
    this.version += 1;
    return this.version;
  }

  value(): number {
    return this.version;
  }
}
