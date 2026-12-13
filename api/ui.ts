import type { Theme } from '../render/theme';
import type { ConnectionState } from '../core/integrity';

export type ViewMessage = { kind: 'loading' | 'empty' | 'error' | 'reconnecting'; text: string; retry?: () => void } | null;

/**
 * The small DOM layer inside the chart container: status pill, jump-to-live, measure actions, state card and a visually hidden
 * aria-live region. Native buttons give keyboard focus, real tap targets (>= 44px) and screen reader semantics for free.
 */
export class Ui {
  readonly root: HTMLDivElement;
  private pill = document.createElement('div'); private dot = document.createElement('span'); private pillText = document.createElement('span');
  private jump = document.createElement('button'); private bar = document.createElement('div');
  private save = document.createElement('button'); private cancel = document.createElement('button');
  private card = document.createElement('div'); private cardText = document.createElement('div'); private retry = document.createElement('button');
  private live = document.createElement('div'); private chip = document.createElement('div');
  private pulse: Animation | null = null; private lastAnnounced = ''; private theme!: Theme;

  constructor(private readonly plotRight: () => number, private readonly onJump: () => void, private readonly onSave: () => void, private readonly onCancel: () => void, private readonly signal: AbortSignal) {
    this.root = document.createElement('div');
    Object.assign(this.root.style, { position: 'absolute', inset: '0', pointerEvents: 'none', font: '12px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' });
    Object.assign(this.pill.style, { position: 'absolute', top: '8px', display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 10px', borderRadius: '12px', fontVariantNumeric: 'tabular-nums', minWidth: '96px', justifyContent: 'center', whiteSpace: 'nowrap' });
    Object.assign(this.dot.style, { width: '8px', height: '8px', borderRadius: '50%', display: 'inline-block' });
    this.pill.append(this.dot, this.pillText); this.pill.setAttribute('role', 'status');
    // Feed-integrity counters (duplicates, late patches, gaps, reconnects). Sits under the pill, right aligned, hidden while everything is clean.
    Object.assign(this.chip.style, { position: 'absolute', top: '40px', display: 'none', padding: '2px 10px', borderRadius: '12px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', font: '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' });
    this.chip.setAttribute('aria-label', 'Feed integrity counters');
    for (const b of [this.jump, this.save, this.cancel, this.retry]) Object.assign(b.style, { pointerEvents: 'auto', minHeight: '44px', minWidth: '44px', padding: '0 14px', borderRadius: '8px', border: '0', font: 'inherit', fontWeight: '600', cursor: 'pointer' });
    this.jump.textContent = 'Jump to live'; this.jump.type = 'button'; this.jump.style.display = 'none'; this.jump.setAttribute('aria-label', 'Jump to live data');
    Object.assign(this.jump.style, { position: 'absolute', bottom: '34px' });
    this.save.textContent = 'Save measure'; this.cancel.textContent = 'Clear'; this.save.type = this.cancel.type = 'button';
    Object.assign(this.bar.style, { position: 'absolute', left: '8px', bottom: '34px', display: 'flex', gap: '8px' }); this.bar.style.display = 'none'; this.bar.append(this.save, this.cancel);
    Object.assign(this.card.style, { position: 'absolute', inset: '0', display: 'none', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: '12px', textAlign: 'center', padding: '16px' });
    this.retry.textContent = 'Retry'; this.retry.type = 'button'; this.retry.style.display = 'none'; this.card.append(this.cardText, this.retry);
    Object.assign(this.live.style, { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }); this.live.setAttribute('aria-live', 'polite'); this.live.setAttribute('aria-atomic', 'true');
    this.root.append(this.card, this.pill, this.chip, this.jump, this.bar, this.live);
    const o = { signal } as AddEventListenerOptions;
    this.jump.addEventListener('click', onJump, o); this.save.addEventListener('click', onSave, o); this.cancel.addEventListener('click', onCancel, o);
    this.retry.addEventListener('click', () => this.currentRetry?.(), o);
  }
  private currentRetry?: () => void;

  setTheme(t: Theme): void {
    this.theme = t;
    for (const b of [this.save, this.cancel, this.jump, this.retry]) { b.style.background = t.accent; b.style.color = t.accentText; }
    this.cancel.style.background = 'transparent'; this.cancel.style.color = t.text; this.cancel.style.boxShadow = `inset 0 0 0 1px ${t.border}`;
    this.cardText.style.color = t.text; this.card.style.background = 'transparent';
  }
  layout(plotW: number): void { this.pill.style.left = `${Math.max(8, plotW - this.pill.offsetWidth - 8)}px`; this.chip.style.left = `${Math.max(8, plotW - this.chip.offsetWidth - 8)}px`; this.jump.style.left = `${Math.max(8, plotW - this.jump.offsetWidth - 8)}px`; void this.plotRight; }

  /** Empty text hides the chip. Text is the full list, e.g. "12 dup · 2 late · 1 gap". */
  setChip(text: string): void {
    const t = this.theme; if (!t) return;
    if (!text) { this.chip.style.display = 'none'; return; }
    this.chip.style.display = 'block'; this.chip.textContent = text; this.chip.style.color = t.text; this.chip.style.background = t.bg; this.chip.style.boxShadow = `inset 0 0 0 1px ${t.warnLine}`;
  }

  setPill(state: ConnectionState, text: string, reducedMotion: boolean): void {
    const t = this.theme; if (!t) return;
    const bad = state === 'stale' || state === 'reconnecting' || state === 'error' || state === 'closed';
    this.pill.style.background = bad ? t.warnFill : 'transparent'; this.pill.style.color = bad ? t.warnText : t.text;
    this.pill.style.boxShadow = `inset 0 0 0 1px ${bad ? t.warnLine : t.border}`;
    this.dot.style.background = bad ? t.warnLine : state === 'live' ? t.live : 'transparent'; this.dot.style.boxShadow = state === 'connecting' ? `inset 0 0 0 2px ${t.textMuted}` : 'none';
    // shape redundancy: live = filled circle, stale/reconnecting = square, so state is never colour only
    this.dot.style.borderRadius = bad ? '2px' : '50%';
    this.pillText.textContent = text;
    if (state === 'live' && !reducedMotion && this.dot.animate) { if (!this.pulse) this.pulse = this.dot.animate([{ opacity: 1 }, { opacity: 0.35 }, { opacity: 1 }], { duration: 2000, iterations: Infinity }); }
    else if (this.pulse) { this.pulse.cancel(); this.pulse = null; }
    const spoken = state; if (spoken !== this.lastAnnounced) { this.lastAnnounced = spoken; this.live.textContent = state === 'live' ? 'Feed live' : state === 'stale' ? 'Feed stale, no recent ticks' : state === 'reconnecting' ? 'Feed disconnected, reconnecting' : state === 'connecting' ? 'Connecting to feed' : 'Feed closed'; }
  }
  showJump(v: boolean): void { this.jump.style.display = v ? '' : 'none'; }
  showMeasureBar(v: boolean): void { this.bar.style.display = v ? 'flex' : 'none'; }
  setMessage(m: ViewMessage): void {
    if (!m) { this.card.style.display = 'none'; return; }
    this.card.style.display = 'flex'; this.cardText.textContent = m.text; this.cardText.style.fontSize = '14px';
    this.retry.style.display = m.retry ? '' : 'none'; this.currentRetry = m.retry; this.card.setAttribute('role', m.kind === 'error' ? 'alert' : 'status');
  }
  destroy(): void { this.pulse?.cancel(); this.pulse = null; this.root.remove(); }
}
