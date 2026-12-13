import type { Timeframe } from '../core/types';

export type AgentEventType = 'bar_closed' | 'gap_detected' | 'reconnected' | 'feed_disconnected' | 'user_measured' | 'viewport_changed';
export const EVENT_TYPES: AgentEventType[] = ['bar_closed', 'gap_detected', 'reconnected', 'feed_disconnected', 'user_measured', 'viewport_changed'];
export interface AgentEvent { id: number; type: AgentEventType; time: string; symbol: string | null; timeframe: Timeframe | null; /** One plain-language line an LLM can read without parsing `data`. */ summary: string; data: Record<string, unknown> }

/** In-memory event bus with a bounded replay buffer: SSE clients can resume with Last-Event-ID after a dropped connection. */
export class EventBus {
  private ring: AgentEvent[] = []; private seq = 0; private subs = new Set<(e: AgentEvent) => void>();
  constructor(private readonly now: () => number = Date.now, private readonly cap = 500) {}
  emit(type: AgentEventType, e: { symbol?: string; timeframe?: Timeframe; summary: string; data?: Record<string, unknown> }): AgentEvent {
    const ev: AgentEvent = { id: ++this.seq, type, time: new Date(this.now()).toISOString(), symbol: e.symbol ?? null, timeframe: e.timeframe ?? null, summary: e.summary, data: e.data ?? {} };
    this.ring.push(ev); if (this.ring.length > this.cap) this.ring.shift();
    for (const cb of this.subs) { try { cb(ev); } catch { /* a broken subscriber must not break the feed */ } }
    return ev;
  }
  /** Events with id > after, oldest first. */
  since(after: number): AgentEvent[] { return this.ring.filter((e) => e.id > after); }
  subscribe(cb: (e: AgentEvent) => void): () => void { this.subs.add(cb); return () => this.subs.delete(cb); }
  get subscribers(): number { return this.subs.size; }
  get lastId(): number { return this.seq; }
}
