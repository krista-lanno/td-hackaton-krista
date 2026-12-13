# Demo script (3 minutes, no slides)

**Before the slot (2 to 3 minutes early, not on stage).** Open `/demo` and `/demo?debug` in two tabs. In a terminal: `export URL=https://td-hackaton-krista-production.up.railway.app TOKEN=<write token>` (set the token beforehand, never type it on screen), then `curl -N "$URL/api/agent/events?since=0&types=gap_detected,user_measured,bar_closed"` so the earlier events are replayed. Press *Skip an interval* in `/demo` now: delivery stops for about two minutes and resumes with a hole, so by the time you start the hatched gap and its `gap_detected` event are already there. Only one drop or skip can run at a time on the shared stream (a second gets `fault_in_progress` with the seconds left), so nobody in the room can freeze it twice. Do not open `?debug` while the skip is still running, its pill would say Connecting.

Live symbol: BTC/USD, 1m, the real Twelve Data stream. On a Sunday FX ticks are slow, crypto is the lively one.

**0:00 Smooth and real (25 s).** The bars update in place, the forming bar is outlined, nothing jumps. Pan, wheel-zoom, hover for OHLC and the per-bar provenance row (source, ticks, late, duplicates). Switch 1m to 15m to 1d and back: no flicker, the view keeps its place.

**0:25 Break the real feed (60 s).** The buttons act on the server, so the agent sees the same fault. Say what is visible:
1. *Drop connection*: pill turns Reconnecting, bars dim, the window is marked. On return the lost interval is backfilled from REST and those bars say `backfill`, confidence reduced.
2. *Skip an interval* (already pressed before the slot): hatched gap with the missing count. Not healed on purpose: hiding it would hide a real feed problem.
3. *Late patch*: the candle flashes once, hover shows `patched`.
4. *Duplicate burst*, *Out-of-order burst*: counters climb, the chart does not change.
5. *50x burst*: message rate times fifty, frames stay smooth because drawing is coalesced.

**1:25 Two-way agent loop (60 s).** In the terminal the SSE stream is already running: scroll to the `gap_detected` event with its plain sentence. Shift-drag a measure on the chart and save it: `user_measured` arrives with change, bars, drawdown. Then POST an annotation (curl in `/llms.txt`, bearer `$TOKEN`, `expires_in_s: 30`): a blue "agent" chip appears on the chart with the source name and disappears on its own. `/api/candles` returns provenance per bar.

**2:25 Prove it (30 s).** Switch to the `?debug` tab. Idle chart: about 60 display frames a second, 0 to 4 painted, the rest skipped. Press *Mount / destroy x50* (start it at the beginning of this part, it takes about 25 to 30 s and says what it is doing): PASS, every count back where it started, 50 of 50 charts garbage-collected, memory flat.

**2:55 Close (5 s).** Same core runs on the server, theme is a plain object, golden fixtures let another language prove its port.

Backup: if the live symbol is quiet, use another live symbol or the dev mock group in the picker. If the network dies, `npm run dev` serves `examples/vanilla.html` with the mock feed; the recorded backup video covers the rest.
