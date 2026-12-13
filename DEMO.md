# Demo script (3 minutes, no slides)

Open `/demo` on a laptop and the phone side by side. Use the Simulated symbols (markets are closed on Sunday), then switch to a live symbol if the market is open.

**0:00 Smooth and honest (30 s).** Live BTC/USD, 1m. Point out: bars update in place, the forming bar is outlined, nothing jumps. Pan, wheel-zoom, hover for the OHLC readout. Switch 1m to 15m to 1d, then back: no flicker, the view keeps its place.

**0:30 Break the feed (75 s).** Click the harness buttons, one at a time, and say what is visible:
1. *Drop connection*: pill turns Reconnecting, bars dim, a window is marked. When it comes back, the lost interval is backfilled and the window closes.
2. *Skip an interval*: hatched gap with the number of missing bars. Not healed on purpose: a hidden gap would hide a real feed problem.
3. *Late patch*: the patched candle flashes once and the late counter goes up.
4. *Duplicate burst* and *Out-of-order burst*: the duplicate counter climbs, the chart does not change.
5. *50x burst*: message rate goes up fifty times, frames stay smooth because drawing is coalesced to one frame.

**1:45 Agents (45 s).** Open `/llms.txt` and `/api/stats?symbol=SIM:BTC/USD`. Run the curl from the llms.txt that POSTs an annotation with the bearer token: it appears on the chart live as a blue "agent" chip. Mention `/api/view`: the agent can see what the human is looking at.

**2:30 Measure (20 s).** Shift-drag on desktop: percent, delta, bars, duration, high/low, max drawdown. Save it as an annotation. On the phone: long-press, then drag.

**2:50 Close (10 s).** `destroy()` leaves nothing behind (leak test), same core runs on the server, theme is a plain object, light/dark follows the system.

Backup: if the live symbol is quiet, stay on SIM symbols. If the network dies, `examples/vanilla.html` runs with no server.
