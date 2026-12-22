// Lulu Steady Equities — low-volatility diversified paper bot for predicted.gg.
// Scoring is MPPM(gamma=10) over NYSE daily splits, which punishes variance hard,
// so the book is small: at most ~18% of equity, spread over broad ETFs and a few
// liquid large caps, entered in tranches. Every race order is tagged
// mf1.<commit8>.<n>. Paper trading only; the API key comes from the environment
// and is never written to disk or the repository.
//
// Usage:
//   CT_API_KEY=... RACE_COMMIT8=<8hex> node node/bot.mjs enter    # tranche entries
//   CT_API_KEY=... RACE_COMMIT8=<8hex> node node/bot.mjs manage   # trim losers/winners
//   node node/bot.mjs plan                                       # dry-run plan

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const API = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const STATE_FILE = join(homedir(), '.predictedgg', 'stocks-bot-state.json');

// Target weights as a fraction of equity. ETFs carry most of the book because a
// single-name jump is exactly what gamma=10 penalises.
const TARGETS = [
  { symbol: 'SPY', weight: 0.06, tranches: 3 },
  { symbol: 'QQQ', weight: 0.04, tranches: 3 },
  { symbol: 'AAPL', weight: 0.03, tranches: 2 },
  { symbol: 'MSFT', weight: 0.03, tranches: 2 },
  { symbol: 'NVDA', weight: 0.02, tranches: 2 },
];
const STOP_LOSS = -0.02; // trim half if a position is down 2%
const TAKE_PROFIT = 0.03; // trim half if a position is up 3%

function loadState() {
  if (existsSync(STATE_FILE)) return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  return { seq: 0, entered: false };
}

function saveState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
}

async function api(path, init = {}) {
  const key = process.env.CT_API_KEY;
  if (!key) throw new Error('CT_API_KEY is not set');
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      'user-agent': 'lulu-steady-equities/1.0',
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// Daily closes from Yahoo Finance's public chart API (predicted.gg serves
// no market data of its own).
async function dailyCloses(symbol) {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}` +
    '?range=6mo&interval=1d';
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  const doc = await res.json();
  const closes = doc?.chart?.result?.[0]?.indicators?.quote?.[0]?.close ?? [];
  return closes.filter((n) => Number.isFinite(n) && n > 0);
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

// Trend filter: full weight only in an uptrend (fast EMA above slow, price above
// slow); reduced weight otherwise rather than shorting into gamma=10 variance.
function trendScale(closes) {
  if (closes.length < 60) return 0.5;
  const window = closes.slice(-90);
  const fast = ema(window, 12);
  const slow = ema(window, 26);
  const last = closes[closes.length - 1];
  if (fast > slow && last > slow) return 1;
  if (fast < slow && last < slow) return 0.35;
  return 0.6;
}

async function placeOrder(state, commit8, body) {
  state.seq += 1;
  const clientOrderId = `mf1.${commit8}.${state.seq}`;
  const accepted = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, ...body }),
  });
  saveState(state);
  console.log(
    `${body.side} ${body.symbol} ${body.notional ? '$' + body.notional : body.qty} ` +
      `tag=${clientOrderId} status=${accepted.order?.status ?? 'accepted'}`,
  );
  return accepted;
}

async function enter(commit8) {
  const state = loadState();
  if (state.entered) {
    console.log('already entered; use manage mode');
    return;
  }
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  console.log(`equity $${equity.toFixed(2)}`);
  for (const target of TARGETS) {
    let scale = 0.6;
    try {
      scale = trendScale(await dailyCloses(target.symbol));
    } catch {
      console.log(`${target.symbol}: price feed unavailable, using scale 0.6`);
    }
    const total = equity * target.weight * scale;
    const perTranche = total / target.tranches;
    console.log(
      `${target.symbol}: trend scale ${scale}, target $${total.toFixed(2)} ` +
        `in ${target.tranches} tranches of $${perTranche.toFixed(2)}`,
    );
    for (let i = 0; i < target.tranches; i += 1) {
      await placeOrder(state, commit8, {
        symbol: target.symbol,
        asset_class: 'stock',
        side: 'buy',
        type: 'market',
        notional: perTranche.toFixed(2),
        time_in_force: 'day',
        extended_hours: true,
      });
    }
  }
  state.entered = true;
  saveState(state);
}

async function manage(commit8) {
  const state = loadState();
  const posList = await api('/v1/positions');
  for (const pos of posList.items ?? []) {
    const qty = Number(pos.qty ?? 0);
    const avg = Number(pos.avg_entry_price ?? pos.average_entry_price ?? 0);
    const mark = Number(pos.mark_price ?? 0);
    if (!(qty > 0 && avg > 0 && mark > 0)) continue;
    const pnl = mark / avg - 1;
    console.log(`${pos.symbol}: qty ${qty}, avg ${avg}, mark ${mark}, pnl ${(pnl * 100).toFixed(2)}%`);
    if (pnl <= STOP_LOSS || pnl >= TAKE_PROFIT) {
      const sellQty = (qty / 2).toFixed(6);
      await placeOrder(state, commit8, {
        symbol: pos.symbol,
        asset_class: 'stock',
        side: 'sell',
        type: 'market',
        qty: sellQty,
        time_in_force: 'day',
        extended_hours: true,
      });
    }
  }
}

async function plan() {
  for (const target of TARGETS) {
    let note = 'feed unavailable';
    try {
      const closes = await dailyCloses(target.symbol);
      note = `last close ${closes[closes.length - 1]}, trend scale ${trendScale(closes)}`;
    } catch {
      // keep default note
    }
    console.log(
      `${target.symbol}: ${note}, base weight ${(target.weight * 100).toFixed(0)}% ` +
        `in ${target.tranches} tranches`,
    );
  }
}

const mode = process.argv[2] || 'plan';
const commit8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (mode !== 'plan' && !/^[0-9a-f]{8}$/.test(commit8)) {
  console.error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit');
  process.exit(1);
}
const run = mode === 'enter' ? enter(commit8) : mode === 'manage' ? manage(commit8) : plan();
run.catch((err) => {
  console.error(err.message);
  process.exit(1);
});
