import type { Theme } from '../render/theme';
import type { ConnectionState } from '../core/integrity';

export type ViewMessage = { kind: 'loading' | 'empty' | 'error' | 'reconnecting'; text: string; retry?: () => void } | null;

const SANS = '"Familjen Grotesk", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** Visual rules for the DOM layer, injected once so the chart stays a single self-contained widget. Colours arrive as --tdc-* variables set from the Theme. */
const CSS = `
.tdc-ui{position:absolute;inset:0;pointer-events:none;font:500 12px/1 ${SANS}}
.tdc-ui .pill{position:absolute;top:8px;display:flex;align-items:center;gap:7px;white-space:nowrap;color:var(--tdc-muted)}
.tdc-ui .dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--tdc-live)}
.tdc-ui .pill[data-state=connecting] .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--tdc-muted)}
.tdc-ui .pill[data-state=quiet] .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--tdc-muted);border-radius:2px}
.tdc-ui .pill[data-state=bad]{color:var(--tdc-text)}
.tdc-ui .pill[data-state=bad] .dot{width:8px;height:8px;border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%);background:var(--tdc-warnLine)}
.tdc-ui .chip{position:absolute;top:30px;display:none;white-space:nowrap;padding:0 0 2px;line-height:1.2;color:var(--tdc-text);border-bottom:1px dotted var(--tdc-warnLine);font-variant-numeric:tabular-nums}
.tdc-ui button{pointer-events:auto;position:relative;min-height:44px;min-width:44px;padding:0 18px;border:0;border-radius:999px;font:500 13px/1 ${SANS};background:var(--tdc-text);color:var(--tdc-bg);cursor:pointer;transition:opacity .15s}
.tdc-ui button::after{content:"";position:absolute;inset:-6px}
.tdc-ui button:hover{opacity:.82}
.tdc-ui button:focus-visible{outline:2px solid var(--tdc-focus);outline-offset:2px}
.tdc-ui .jump{position:absolute;bottom:40px}
.tdc-ui .bar{position:absolute;left:8px;bottom:40px;display:none;gap:8px}
.tdc-ui .bar button{min-height:36px}
.tdc-ui .bar .cancel{background:transparent;color:var(--tdc-text);box-shadow:inset 0 0 0 1px var(--tdc-border)}
.tdc-ui .card{position:absolute;inset:0;display:none;align-items:center;justify-content:center;flex-direction:column;gap:12px;text-align:center;padding:16px}
.tdc-ui .card-text{font:400 20px/1.35 ${SANS};letter-spacing:-.01em;max-width:30ch;color:var(--tdc-muted)}
.tdc-ui .card[data-kind=error] .card-text{color:var(--tdc-text)}
.tdc-ui .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (prefers-reduced-motion:reduce){.tdc-ui button{transition:none}}
`;
let injected = false;
function injectCss(): void {
  if (injected || typeof document === 'undefined') return;
  const s = document.createElement('style'); s.setAttribute('data-tdc', ''); s.textContent = CSS; document.head.appendChild(s); injected = true;
}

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
    injectCss();
    this.root = document.createElement('div'); this.root.className = 'tdc-ui';
    this.pill.className = 'pill'; this.dot.className = 'dot'; this.pill.append(this.dot, this.pillText); this.pill.setAttribute('role', 'status');
    // Feed-integrity counters (duplicates, late patches, gaps, reconnects). Sits under the pill, right aligned, hidden while everything is clean.
    this.chip.className = 'chip'; this.chip.setAttribute('aria-label', 'Feed integrity counters');
    for (const b of [this.jump, this.save, this.cancel, this.retry]) b.type = 'button';
    this.jump.className = 'jump'; this.jump.textContent = 'Jump to live'; this.jump.style.display = 'none'; this.jump.setAttribute('aria-label', 'Jump to live data');
    this.save.textContent = 'Save measure'; this.cancel.textContent = 'Clear'; this.cancel.className = 'cancel';
    this.bar.className = 'bar'; this.bar.append(this.save, this.cancel);
    this.card.className = 'card'; this.cardText.className = 'card-text'; this.retry.textContent = 'Retry'; this.retry.style.display = 'none'; this.card.append(this.cardText, this.retry);
    this.live.className = 'sr'; this.live.setAttribute('aria-live', 'polite'); this.live.setAttribute('aria-atomic', 'true');
    this.root.append(this.card, this.pill, this.chip, this.jump, this.bar, this.live);
    const o = { signal } as AddEventListenerOptions;
    this.jump.addEventListener('click', onJump, o); this.save.addEventListener('click', onSave, o); this.cancel.addEventListener('click', onCancel, o);
    this.retry.addEventListener('click', () => this.currentRetry?.(), o);
  }
  private currentRetry?: () => void;

  setTheme(t: Theme): void {
    this.theme = t; const s = this.root.style;
    s.setProperty('--tdc-text', t.text); s.setProperty('--tdc-bg', t.bg); s.setProperty('--tdc-muted', t.textMuted); s.setProperty('--tdc-border', t.border);
    s.setProperty('--tdc-live', t.live); s.setProperty('--tdc-warnLine', t.warnLine); s.setProperty('--tdc-focus', t.focus);
  }
  layout(plotW: number): void { this.pill.style.left = `${Math.max(8, plotW - this.pill.offsetWidth - 8)}px`; this.chip.style.left = `${Math.max(8, plotW - this.chip.offsetWidth - 8)}px`; this.jump.style.left = `${Math.max(8, plotW - this.jump.offsetWidth - 8)}px`; void this.plotRight; }

  /** Empty text hides the chip. Text is the full list, e.g. "12 dup · 2 late · 1 gap". */
  setChip(text: string): void {
    if (!this.theme) return;
    if (!text) { this.chip.style.display = 'none'; return; }
    this.chip.style.display = 'block'; this.chip.textContent = text;
  }

  setPill(state: ConnectionState, text: string, reducedMotion: boolean): void {
    if (!this.theme) return;
    // shape redundancy: live = filled circle, connecting = ring, stale/reconnecting = triangle, so state is never colour only
    const bad = state === 'stale' || state === 'reconnecting' || state === 'error' || state === 'closed';
    this.pill.dataset.state = bad ? 'bad' : state; this.pillText.textContent = text;
    if (state === 'live' && !reducedMotion && this.dot.animate) { if (!this.pulse) this.pulse = this.dot.animate([{ opacity: 1 }, { opacity: 0.35 }, { opacity: 1 }], { duration: 2000, iterations: Infinity }); }
    else if (this.pulse) { this.pulse.cancel(); this.pulse = null; }
    const spoken = state; if (spoken !== this.lastAnnounced) { this.lastAnnounced = spoken; this.live.textContent = state === 'live' ? 'Feed live' : state === 'stale' ? 'Feed stale, no recent ticks' : state === 'quiet' ? 'Feed connected, this symbol is quiet' : state === 'reconnecting' ? 'Feed disconnected, reconnecting' : state === 'connecting' ? 'Connecting to feed' : 'Feed closed'; }
  }
  showJump(v: boolean): void { this.jump.style.display = v ? '' : 'none'; }
  showMeasureBar(v: boolean): void { this.bar.style.display = v ? 'flex' : 'none'; }
  setMessage(m: ViewMessage): void {
    if (!m) { this.card.style.display = 'none'; return; }
    this.card.style.display = 'flex'; this.card.dataset.kind = m.kind; this.cardText.textContent = m.text;
    this.retry.style.display = m.retry ? '' : 'none'; this.currentRetry = m.retry; this.card.setAttribute('role', m.kind === 'error' ? 'alert' : 'status');
  }
  destroy(): void { this.pulse?.cancel(); this.pulse = null; this.root.remove(); }
}
