export class KillSwitch {
  private enabled = false;
  private reason = '';

  enable(confirm: boolean, reason = 'manual'): { ok: boolean; code?: string } {
    if (!confirm) return { ok: false, code: 'CONFIRM_REQUIRED' };
    this.enabled = true;
    this.reason = reason;
    return { ok: true };
  }

  disable(confirm: boolean): { ok: boolean; code?: string } {
    if (!confirm) return { ok: false, code: 'CONFIRM_REQUIRED' };
    this.enabled = false;
    this.reason = '';
    return { ok: true };
  }

  status(): { enabled: boolean; reason: string } {
    return { enabled: this.enabled, reason: this.reason };
  }
}
