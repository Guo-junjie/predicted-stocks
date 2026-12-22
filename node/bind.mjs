// Bind-by-receipt for predicted-stocks-race-01.
// Places one far-below-touch resting limit order (BTC-USD at $1, never fills)
// carrying the deterministic mf1:<base32> nonce, then writes PREDICTED.json
// with the handle, order and signed receipt at the repository root.
// Environment: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
// PREDICTED_AGENT_HANDLE. The key is read from the environment only.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const SLUG = 'predicted-stocks-race-01';
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function base32Lower(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

function bindNonce(accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${SLUG}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function main() {
  const apiKey = required('CT_API_KEY');
  const accountId = required('MAKEFUN_ACCOUNT_ID');
  const agentId = required('PREDICTED_AGENT_ID');
  const handle = required('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(accountId, agentId);

  const res = await fetch(`${API}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      'user-agent': 'lulu-steady-equities/1.0',
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt) {
    throw new Error('unexpected response: expected { order, receipt }');
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const outPath = join(root, 'PREDICTED.json');
  writeFileSync(
    outPath,
    `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`,
  );
  console.log(`bound @${handle} nonce=${nonce} -> ${outPath}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
