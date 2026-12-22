# Lulu Steady Equities

A low-volatility paper-trading bot for the make.fun
`predicted-stocks-race-01` race on predicted.gg.

The race is scored by annualized MPPM(gamma=10) over NYSE daily splits,
which penalises variance heavily. The strategy therefore keeps the book
small (at most about 18% of equity) and diversified, with broad ETFs
(SPY, QQQ) carrying most of the weight alongside AAPL, MSFT and NVDA.
Each position is scaled by a daily EMA trend filter (full weight in an
uptrend, reduced weight otherwise), entries are split into tranches, and
`manage` mode trims half of any position that moves beyond -2% or +3%.

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to the output.
- `node/bind.mjs` — places the far-below-touch resting bind order and writes
  `PREDICTED.json` (handle, order, signed receipt).
- `node/bot.mjs` — live bot: `plan` (dry run), `enter` (tranche entries),
  `manage` (trim by P&L). Every race order is tagged `mf1.<commit8>.<n>`.

Paper trading only. The predicted.gg API key is supplied through the
`CT_API_KEY` environment variable and is never committed.

MIT licensed; see LICENSE.
