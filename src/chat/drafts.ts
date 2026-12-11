export type DraftAction = 'close' | 'enter';

export interface DraftPreview {
  symbol?: string;
  planId?: string;
  side?: 'LONG' | 'SHORT';
  qty?: number;
  riskPct?: number;
  sl?: number;
  tp1?: number;
  tp2?: number;
  tier?: string;
}

export interface Draft {
  id: string;
  action: DraftAction;
  preview: DraftPreview;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'executing' | 'confirmed' | 'cancelled';
  reply?: string;
  result?: unknown;
}

export interface DraftClaim {
  ok: boolean;
  code?: string;
  already?: boolean;
  draft?: Draft;
}

/** G-07: an EXECUTE action is a two-step draft, never a single message. */
export class DraftStore {
  private readonly drafts = new Map<string, Draft>();
  private seq = 0;

  constructor(private readonly now: () => number = Date.now) {}

  create(action: DraftAction, preview: DraftPreview, ttlMs = 3 * 60_000): Draft {
    this.seq += 1;
    const now = this.now();
    const draft: Draft = {
      id: `drf_${now.toString(36)}_${this.seq.toString(36)}`,
      action,
      preview,
      createdAt: now,
      expiresAt: now + ttlMs,
      status: 'pending'
    };
    this.drafts.set(draft.id, draft);
    return draft;
  }

  get(id: string): Draft | null {
    return this.drafts.get(id) ?? null;
  }

  claim(id: string): DraftClaim {
    const draft = this.drafts.get(id);
    if (!draft) return { ok: false, code: 'DRAFT_NOT_FOUND' };
    if (draft.status === 'confirmed') return { ok: true, already: true, draft };
    // A second confirm must never place a second order — including while the
    // first one is still in flight.
    if (draft.status === 'executing') return { ok: false, code: 'DRAFT_IN_PROGRESS', draft };
    if (draft.status === 'cancelled') return { ok: false, code: 'DRAFT_CANCELLED', draft };
    if (this.now() > draft.expiresAt) return { ok: false, code: 'DRAFT_EXPIRED', draft };
    draft.status = 'executing';
    return { ok: true, draft };
  }

  /** Commit on success; release on failure so a failed order can be retried. */
  finish(id: string, reply: string, result: unknown, ok = true): Draft | null {
    const draft = this.drafts.get(id);
    if (!draft) return null;
    draft.reply = reply;
    draft.result = result;
    draft.status = ok ? 'confirmed' : 'pending';
    return draft;
  }

  cancel(id: string): Draft | null {
    const draft = this.drafts.get(id);
    if (!draft) return null;
    if (draft.status === 'pending') draft.status = 'cancelled';
    return draft;
  }
}
