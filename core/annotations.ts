export type AnnotationKind = 'line' | 'zone' | 'note' | 'measure';
export interface AnnotationSource { type: 'human' | 'agent'; name: string }
/** Anchored by time and price (not index) so annotations survive timeframe switches and history prepends. */
export interface Annotation { id: string; kind: AnnotationKind; source: AnnotationSource; label: string; t1: number; p1: number; t2?: number; p2?: number; createdAt: number;
  /** Epoch ms after which the annotation removes itself (agents use this for short-lived callouts). */
  expiresAt?: number;
  /** Small structured payload, e.g. the numbers of a saved measure (change_pct, bars, max_drawdown_pct ...). */
  meta?: Record<string, number | string> }
export type AnnotationInput = Omit<Annotation, 'id' | 'createdAt'>;
export type ValidationResult = { ok: true; value: AnnotationInput } | { ok: false; error: { code: string; message: string; field?: string } };

const KINDS: AnnotationKind[] = ['line', 'zone', 'note', 'measure'];
const bad = (field: string, message: string): ValidationResult => ({ ok: false, error: { code: 'invalid_annotation', message, field } });
const time = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? v : NaN);

/** Shared by the browser and the agent API. Accepts ISO strings or epoch ms for times. */
export function validateAnnotation(x: unknown, forceSource?: AnnotationSource, now: number = Date.now()): ValidationResult {
  if (!x || typeof x !== 'object') return bad('body', 'Body must be a JSON object');
  const o = x as Record<string, unknown>;
  const kind = o.kind as AnnotationKind;
  if (!KINDS.includes(kind)) return bad('kind', `kind must be one of ${KINDS.join(', ')}`);
  const label = typeof o.label === 'string' ? o.label.trim() : '';
  if (label.length > 200) return bad('label', 'label must be at most 200 characters');
  const t1 = time(o.t1 ?? o.time), p1 = Number(o.p1 ?? o.price);
  if (!Number.isFinite(t1) || t1 < 0) return bad('t1', 't1 must be an ISO timestamp or epoch ms');
  if (!(p1 > 0) || !Number.isFinite(p1)) return bad('p1', 'p1 (price) must be a positive number');
  let t2: number | undefined, p2: number | undefined;
  if (kind !== 'note') {
    t2 = time(o.t2); p2 = Number(o.p2);
    if (!Number.isFinite(t2) || (t2 as number) < 0) return bad('t2', 't2 is required for this kind');
    if (!(p2 > 0) || !Number.isFinite(p2)) return bad('p2', 'p2 (price) is required for this kind and must be positive');
  }
  let source: AnnotationSource;
  if (forceSource) source = forceSource;
  else {
    const s = (o.source ?? {}) as Record<string, unknown>;
    const type = s.type === 'agent' ? 'agent' : 'human';
    const name = typeof s.name === 'string' ? s.name.trim().slice(0, 40) : '';
    if (type === 'agent' && !name) return bad('source.name', 'agent annotations need source.name');
    source = { type, name: name || 'you' };
  }
  let expiresAt: number | undefined;
  if (o.expires_in_s !== undefined) { const n = Number(o.expires_in_s); if (!Number.isFinite(n) || n < 1 || n > 7 * 86_400) return bad('expires_in_s', 'expires_in_s must be between 1 and 604800 seconds'); expiresAt = now + Math.round(n * 1000); }
  else if (o.expires_at !== undefined) { const n = time(o.expires_at); if (!Number.isFinite(n) || n <= now || n > now + 7 * 86_400_000) return bad('expires_at', 'expires_at must be a future ISO timestamp within 7 days'); expiresAt = n; }
  let meta: Record<string, number | string> | undefined;
  if (o.meta !== undefined) {
    if (!o.meta || typeof o.meta !== 'object' || Array.isArray(o.meta)) return bad('meta', 'meta must be an object');
    const ent = Object.entries(o.meta as Record<string, unknown>); if (ent.length > 12) return bad('meta', 'meta has at most 12 fields');
    meta = {}; for (const [k, v] of ent) { if (typeof v === 'number' && Number.isFinite(v)) meta[k.slice(0, 30)] = v; else if (typeof v === 'string') meta[k.slice(0, 30)] = v.slice(0, 80); else return bad('meta', 'meta values must be numbers or short strings'); }
  }
  return { ok: true, value: { kind, source, label, t1, p1, ...(t2 !== undefined ? { t2, p2 } : {}), ...(expiresAt !== undefined ? { expiresAt } : {}), ...(meta ? { meta } : {}) } };
}

export class AnnotationStore {
  private items = new Map<string, Annotation>();
  private seq = 0;
  version = 0;
  constructor(private readonly max = 200, private readonly clock: () => number = Date.now) {}
  add(v: AnnotationInput): Annotation {
    const a: Annotation = { ...v, id: `a${++this.seq}`, createdAt: this.clock() };
    this.items.set(a.id, a);
    if (this.items.size > this.max) this.items.delete(this.items.keys().next().value as string);
    this.version++;
    return a;
  }
  /** Remove and return the ids of annotations whose expiry has passed. */
  sweep(now: number = this.clock()): string[] { const out: string[] = []; for (const a of this.items.values()) if (a.expiresAt !== undefined && a.expiresAt <= now) out.push(a.id); for (const id of out) this.items.delete(id); if (out.length) this.version++; return out; }
  remove(id: string): boolean { const r = this.items.delete(id); if (r) this.version++; return r; }
  clear(): void { this.items.clear(); this.version++; }
  list(): Annotation[] { return [...this.items.values()]; }
  get size(): number { return this.items.size; }
}
