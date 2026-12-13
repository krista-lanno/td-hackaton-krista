# Demo script (3 minutes, no slides)

Open `/demo` on the laptop and `/demo?debug` in a second tab (or the phone). Live symbol: BTC/USD, 1m, the real Twelve Data stream. On a Sunday FX ticks are slow, crypto is the lively one. Keep a terminal ready with the SSE command below.

**0:00 Smooth and real (25 s).** The bars update in place, the forming bar is outlined, nothing jumps. Pan, wheel-zoom, hover for OHLC and the per-bar provenance row (source, ticks, late, duplicates). Switch 1m to 15m to 1d and back: no flicker, the view keeps its place.

**0:25 Break the real feed (60 s).** First click *Skip an interval*: delivery stops silently for about two minutes and then resumes with a hole, so the hatched gap (and the `gap_detected` event) appears by the time you reach the agent part. The buttons act on the server, so the agent sees the same fault. Say what is visible:
1. *Drop connection*: pill turns Reconnecting, bars dim, the window is marked. On return the lost interval is backfilled from REST and those bars say `backfill`, confidence reduced.
2. *Skip an interval* (started first): hatched gap with the missing count. Not healed on purpose: hiding it would hide a real feed problem. Do not open `?debug` until it has resumed, or its pill says Connecting.
3. *Late patch*: the candle flashes once, hover shows `patched`.
4. *Duplicate burst*, *Out-of-order burst*: counters climb, the chart does not change.
5. *50x burst*: message rate times fifty, frames stay smooth because drawing is coalesced.

**1:25 Two-way agent loop (60 s).** In the terminal: `curl -N "$URL/api/agent/events?types=gap_detected,user_measured,bar_closed"`. Click *Skip an interval*: a `gap_detected` event with a plain sentence arrives. Shift-drag a measure on the chart and save it: `user_measured` arrives with change, bars, drawdown. Then POST an annotation (curl in `/llms.txt`, with `expires_in_s: 30`): a blue "agent" chip appears on the chart with the source name and disappears on its own. `/api/candles` returns provenance per bar.

**2:25 Prove it (30 s).** Switch to the `?debug` tab. Idle chart: about 60 display frames a second, 0 to 4 painted, the rest skipped. Press *Mount / destroy x50* (start it at the beginning of this part, it takes about 25 s and says what it is doing): PASS, every count back where it started, 50 of 50 charts garbage-collected, memory flat.

**2:55 Close (5 s).** Same core runs on the server, theme is a plain object, golden fixtures let another language prove its port.

Backup: if the live symbol is quiet, use another live symbol or the dev mock group in the picker. If the network dies, `npm run dev` serves `examples/vanilla.html` with the mock feed; the recorded backup video covers the rest.
