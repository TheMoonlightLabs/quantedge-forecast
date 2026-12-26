import test from "node:test";
import assert from "node:assert/strict";
import worker, { runWalkForwardBacktest } from "../worker/index.js";

function makeSyntheticCandles(n = 120, drift = 0.002) {
  const out = [];
  let price = 45000;
  const start = 1760000000;
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i / 6) * 0.012;
    const ret = drift + wave;
    const open = price;
    price = price * Math.exp(ret);
    out.push({
      t: start + i * 86400,
      date: new Date((start + i * 86400) * 1000).toISOString().slice(0, 10),
      open,
      high: Math.max(open, price) * 1.01,
      low: Math.min(open, price) * 0.99,
      close: price,
      volume: 10000 + i * 25,
    });
  }
  return out;
}

test("walk-forward backtest produces bounded metrics & calibration bins", () => {
  const candles = makeSyntheticCandles(120, 0.002);
  for (const strat of ["momentum_ewma", "mean_reversion_zscore", "vol_target_trend"]) {
    const res = runWalkForwardBacktest(candles, strat, 14);
    assert.equal(res.strategy, strat);
    assert.ok(res.sample_days > 80);
    assert.ok(res.metrics.brier_score >= 0 && res.metrics.brier_score <= 1);
    assert.ok(res.metrics.expected_calibration_error >= 0 && res.metrics.expected_calibration_error <= 1);
    assert.ok(res.metrics.max_drawdown_pct >= 0 && res.metrics.max_drawdown_pct <= 100);
    assert.ok(res.live_next_24h_forecast.p_up > 0 && res.live_next_24h_forecast.p_up < 1);
    assert.equal(res.calibration_bins.length, 5);
    assert.ok(res.equity_curve.length > 0);
  }
});

test("GET /health and /.well-known/x402 return 200", async () => {
  const h = await worker.fetch(new Request("https://example.com/health"));
  assert.equal(h.status, 200);
  const hj = await h.json();
  assert.equal(hj.status, "ok");

  const x = await worker.fetch(new Request("https://example.com/.well-known/x402"));
  assert.equal(x.status, 200);
  const xj = await x.json();
  assert.equal(xj.protocol, "x402-ed25519-v1");
});

test("GET /v1/backtest rejects unsupported symbol and strategy with 400", async () => {
  const r1 = await worker.fetch(new Request("https://example.com/v1/backtest?symbol=DOGE-USD"));
  assert.equal(r1.status, 400);
  const r2 = await worker.fetch(new Request("https://example.com/v1/backtest?symbol=BTC-USD&strategy=bogus"));
  assert.equal(r2.status, 400);
});

test("POST /v1/batch-backtest enforces prop-1/2/3 x402 (rejects missing & forged 128-hex headers with 402)", async () => {
  const rMissing = await worker.fetch(
    new Request("https://example.com/v1/batch-backtest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbols: ["BTC-USD"] }),
    })
  );
  assert.equal(rMissing.status, 402);

  const forgedHeader = JSON.stringify({
    pubkey_hex: "a".repeat(64),
    signature_hex: "b".repeat(128),
    nonce: "forged-nonce-1234",
    timestamp: new Date().toISOString(),
    resource: "/v1/batch-backtest",
    amount: 0.003,
  });
  const rForged = await worker.fetch(
    new Request("https://example.com/v1/batch-backtest", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": forgedHeader,
      },
      body: JSON.stringify({ symbols: ["BTC-USD"] }),
    })
  );
  assert.equal(rForged.status, 402);
  const body = await rForged.json();
  assert.equal(body.error, "payment_required");
});
