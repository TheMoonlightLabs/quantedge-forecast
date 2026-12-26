// QuantEdge v0.1.0 — Empirical Quantitative Forecasting, Walk-Forward Backtesting & Polymarket Calibration API
// Zero external dependencies; runs natively on Cloudflare Workers & Node.js 22+.

const VERSION = "0.1.0";
const SUPPORTED_SYMBOLS = ["BTC-USD", "ETH-USD", "SOL-USD"];
const SUPPORTED_STRATEGIES = ["momentum_ewma", "mean_reversion_zscore", "vol_target_trend"];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Payment, X-Payment-Receipt, X-402-Payment",
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex) {
  if (typeof hex !== "string" || !/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// prop-1 / prop-2 hardened WebCrypto Ed25519 x402 verification
async function verifyX402Payment(request, resourcePath, amountUsdc) {
  const header =
    request.headers.get("X-Payment") ||
    request.headers.get("X-Payment-Receipt") ||
    request.headers.get("X-402-Payment");
  if (!header) {
    return { ok: false, reason: "missing_x402_payment_header" };
  }
  let parsed;
  try {
    parsed = JSON.parse(header);
  } catch {
    return { ok: false, reason: "invalid_json_payment_header" };
  }
  const { pubkey_hex, signature_hex, nonce, timestamp, resource, amount } = parsed || {};
  if (
    typeof pubkey_hex !== "string" ||
    !/^[0-9a-f]{64}$/i.test(pubkey_hex) ||
    typeof signature_hex !== "string" ||
    !/^[0-9a-f]{128}$/i.test(signature_hex) ||
    typeof nonce !== "string" ||
    nonce.length < 8 ||
    typeof timestamp !== "string"
  ) {
    return { ok: false, reason: "malformed_x402_fields" };
  }
  if (resource !== resourcePath) {
    return { ok: false, reason: "resource_mismatch" };
  }
  if (Number(amount) < amountUsdc) {
    return { ok: false, reason: "insufficient_amount" };
  }
  try {
    const pubBytes = hexToBytes(pubkey_hex);
    const sigBytes = hexToBytes(signature_hex);
    if (!pubBytes || !sigBytes) return { ok: false, reason: "invalid_hex" };
    const key = await crypto.subtle.importKey("raw", pubBytes, { name: "Ed25519" }, false, ["verify"]);
    const preimage = `x402:v1:${resource}:${amount}:${nonce}:${timestamp}`;
    const valid = await crypto.subtle.verify("Ed25519", key, sigBytes, new TextEncoder().encode(preimage));
    if (!valid) return { ok: false, reason: "invalid_ed25519_signature" };
    return { ok: true, payer_pubkey_hex: pubkey_hex.toLowerCase(), nonce };
  } catch {
    return { ok: false, reason: "ed25519_verification_error" };
  }
}

// Fetch live Coinbase Exchange daily candles: [[time, low, high, open, close, volume], ...]
export async function fetchCoinbaseCandles(symbol, limit = 180) {
  const url = `https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}/candles?granularity=86400`;
  const resp = await fetch(url, {
    headers: { "User-Agent": "QuantEdge-Worker/0.1.0", Accept: "application/json" },
  });
  if (!resp.ok) {
    throw new Error(`Coinbase upstream error: HTTP ${resp.status}`);
  }
  const raw = await resp.json();
  if (!Array.isArray(raw) || raw.length < 30) {
    throw new Error("Insufficient candle history from Coinbase");
  }
  // Coinbase returns newest-first; sort ascending by timestamp
  const sorted = raw
    .map((c) => ({
      t: Number(c[0]),
      date: new Date(Number(c[0]) * 1000).toISOString().slice(0, 10),
      low: Number(c[1]),
      high: Number(c[2]),
      open: Number(c[3]),
      close: Number(c[4]),
      volume: Number(c[5]),
    }))
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.t - b.t);

  const clamped = Math.max(40, Math.min(300, Number(limit) || 180));
  return sorted.slice(-clamped);
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-Math.max(-12, Math.min(12, x))));
}

function mean(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

function stddev(arr) {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  const v = arr.reduce((s, x) => s + (x - m) ** 2, 0) / (arr.length - 1);
  return Math.sqrt(v);
}

// Pure deterministic walk-forward out-of-sample backtesting engine
export function runWalkForwardBacktest(candles, strategy = "momentum_ewma", lookback = 14) {
  const lb = Math.max(5, Math.min(60, Math.floor(Number(lookback) || 14)));
  const closes = candles.map((c) => c.close);
  const rets = [];
  for (let i = 1; i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }

  let equity = 1.0;
  let bhEquity = 1.0;
  let peak = 1.0;
  let maxDd = 0.0;
  const stratRets = [];
  const bhRets = [];
  const curve = [];
  const preds = [];
  let wins = 0;
  let grossProfit = 0;
  let grossLoss = 0;

  // Walk-forward: at day i, only use candles[0..i] to predict return from i -> i+1
  for (let i = lb; i < rets.length; i++) {
    const histRets = rets.slice(i - lb, i);
    const histCloses = closes.slice(i - lb, i + 1);
    const vol = Math.max(1e-4, stddev(histRets));
    const annVol = vol * Math.sqrt(365);

    // EWMA momentum score
    const alpha = 2 / (lb + 1);
    let ewma = histRets[0];
    for (let k = 1; k < histRets.length; k++) {
      ewma = alpha * histRets[k] + (1 - alpha) * ewma;
    }
    const momZ = ewma / vol;

    // Mean-reversion z-score vs rolling SMA
    const sma = mean(histCloses);
    const priceStd = Math.max(1e-6, stddev(histCloses));
    const priceZ = (closes[i] - sma) / priceStd;

    let signal = 0;
    let pUp = 0.5;
    if (strategy === "momentum_ewma") {
      pUp = sigmoid(momZ * 1.4);
      signal = pUp >= 0.52 ? 1 : pUp <= 0.48 ? -0.5 : 0;
    } else if (strategy === "mean_reversion_zscore") {
      pUp = sigmoid(-priceZ * 0.9);
      signal = priceZ < -1.0 ? 1 : priceZ > 1.2 ? -0.5 : 0;
    } else {
      // vol_target_trend: target 25% annualized vol scaled by trend
      pUp = sigmoid(momZ * 1.2 - priceZ * 0.25);
      const volScale = Math.min(1.5, 0.25 / Math.max(0.1, annVol));
      signal = (pUp >= 0.5 ? 1 : -0.5) * volScale;
    }

    const nextRet = rets[i]; // out-of-sample return from i to i+1
    const simpleNextRet = Math.exp(nextRet) - 1;
    const txCost = 0.0005 * Math.abs(signal); // 5 bps realistic slippage/fee
    const sRet = signal * simpleNextRet - txCost;

    equity *= 1 + sRet;
    bhEquity *= 1 + simpleNextRet;
    if (equity > peak) peak = equity;
    const dd = (peak - equity) / peak;
    if (dd > maxDd) maxDd = dd;

    stratRets.push(sRet);
    bhRets.push(simpleNextRet);
    if (sRet > 0) {
      wins++;
      grossProfit += sRet;
    } else if (sRet < 0) {
      grossLoss += Math.abs(sRet);
    }

    const y = nextRet > 0 ? 1 : 0;
    preds.push({ p: pUp, y });
    curve.push({
      date: candles[i + 1].date,
      equity: Number(equity.toFixed(4)),
      buy_hold: Number(bhEquity.toFixed(4)),
      drawdown: Number((-dd).toFixed(4)),
      p_up: Number(pUp.toFixed(4)),
    });
  }

  const n = stratRets.length || 1;
  const meanR = mean(stratRets);
  const stdR = Math.max(1e-6, stddev(stratRets));
  const downside = stratRets.filter((r) => r < 0);
  const downStd = Math.max(1e-6, stddev(downside.length >= 2 ? downside : [-1e-4, -1e-4]));
  const sharpe = (meanR / stdR) * Math.sqrt(365);
  const sortino = (meanR / downStd) * Math.sqrt(365);

  // Probabilistic calibration metrics (Brier Score, Log-Loss, 5-bin ECE)
  const brier = mean(preds.map((d) => (d.p - d.y) ** 2));
  const logLoss = mean(
    preds.map((d) => {
      const pc = Math.max(1e-5, Math.min(1 - 1e-5, d.p));
      return -(d.y * Math.log(pc) + (1 - d.y) * Math.log(1 - pc));
    })
  );

  const bins = Array.from({ length: 5 }, (_, idx) => ({
    bin: `${idx * 20}-${(idx + 1) * 20}%`,
    count: 0,
    sumP: 0,
    sumY: 0,
  }));
  for (const d of preds) {
    const idx = Math.min(4, Math.floor(d.p * 5));
    bins[idx].count++;
    bins[idx].sumP += d.p;
    bins[idx].sumY += d.y;
  }
  let ece = 0;
  const calibrationBins = bins.map((b) => {
    const avgP = b.count ? b.sumP / b.count : null;
    const avgY = b.count ? b.sumY / b.count : null;
    if (b.count) ece += (b.count / preds.length) * Math.abs(avgP - avgY);
    return {
      bin: b.bin,
      count: b.count,
      avg_pred: avgP !== null ? Number(avgP.toFixed(4)) : null,
      empirical_freq: avgY !== null ? Number(avgY.toFixed(4)) : null,
    };
  });

  // Live next-24h forecast from latest lookback window
  const latestRets = rets.slice(-lb);
  const latestCloses = closes.slice(-(lb + 1));
  const latestVol = Math.max(1e-4, stddev(latestRets));
  const alpha = 2 / (lb + 1);
  let ewma = latestRets[0];
  for (let k = 1; k < latestRets.length; k++) ewma = alpha * latestRets[k] + (1 - alpha) * ewma;
  const momZ = ewma / latestVol;
  const sma = mean(latestCloses);
  const priceZ = (closes[closes.length - 1] - sma) / Math.max(1e-6, stddev(latestCloses));
  const nextPUp =
    strategy === "momentum_ewma"
      ? sigmoid(momZ * 1.4)
      : strategy === "mean_reversion_zscore"
      ? sigmoid(-priceZ * 0.9)
      : sigmoid(momZ * 1.2 - priceZ * 0.25);

  const kelly = Math.max(0, Math.min(0.25, 2 * nextPUp - 1));

  return {
    strategy,
    lookback_days: lb,
    sample_days: n,
    period: { start: candles[0].date, end: candles[candles.length - 1].date },
    latest_close: closes[closes.length - 1],
    metrics: {
      total_return_pct: Number(((equity - 1) * 100).toFixed(2)),
      buy_hold_return_pct: Number(((bhEquity - 1) * 100).toFixed(2)),
      alpha_vs_bh_pct: Number(((equity - bhEquity) * 100).toFixed(2)),
      annualized_sharpe: Number(sharpe.toFixed(3)),
      annualized_sortino: Number(sortino.toFixed(3)),
      max_drawdown_pct: Number((maxDd * 100).toFixed(2)),
      win_rate_pct: Number(((wins / n) * 100).toFixed(2)),
      profit_factor: Number((grossProfit / Math.max(1e-6, grossLoss)).toFixed(3)),
      brier_score: Number(brier.toFixed(4)),
      log_loss: Number(logLoss.toFixed(4)),
      expected_calibration_error: Number(ece.toFixed(4)),
    },
    live_next_24h_forecast: {
      p_up: Number(nextPUp.toFixed(4)),
      p_down: Number((1 - nextPUp).toFixed(4)),
      realized_vol_ann_pct: Number((latestVol * Math.sqrt(365) * 100).toFixed(2)),
      momentum_zscore: Number(momZ.toFixed(3)),
      mean_reversion_zscore: Number(priceZ.toFixed(3)),
      half_kelly_fraction: Number((kelly * 0.5).toFixed(4)),
      fair_decimal_odds_up: Number((1 / Math.max(0.01, nextPUp)).toFixed(3)),
    },
    calibration_bins: calibrationBins,
    equity_curve: curve.slice(-90),
  };
}

export async function fetchPolymarketCalibration(limit = 12) {
  const n = Math.max(1, Math.min(25, Number(limit) || 12));
  const url = `https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=${n}&order=volume24hr&ascending=false`;
  const resp = await fetch(url, {
    headers: { "User-Agent": "QuantEdge-Worker/0.1.0", Accept: "application/json" },
  });
  if (!resp.ok) throw new Error(`Polymarket upstream error: HTTP ${resp.status}`);
  const markets = await resp.json();
  const analyzed = [];
  for (const m of markets) {
    let prices = [];
    let outcomes = [];
    try {
      prices = typeof m.outcomePrices === "string" ? JSON.parse(m.outcomePrices).map(Number) : [];
      outcomes = typeof m.outcomes === "string" ? JSON.parse(m.outcomes) : [];
    } catch {
      continue;
    }
    if (prices.length < 2 || prices.some((p) => !Number.isFinite(p))) continue;
    const sumP = prices.reduce((a, b) => a + b, 0);
    const overroundBps = Math.round((sumP - 1) * 10000);
    // Shannon entropy in bits
    const normP = prices.map((p) => Math.max(1e-6, p / Math.max(1e-6, sumP)));
    const entropy = -normP.reduce((s, p) => s + p * Math.log2(p), 0);
    analyzed.push({
      id: m.id,
      slug: m.slug,
      question: m.question,
      end_date: m.endDate,
      volume_usd: Number(Number(m.volume || 0).toFixed(2)),
      liquidity_usd: Number(Number(m.liquidity || 0).toFixed(2)),
      outcomes: outcomes.map((name, i) => ({
        name,
        implied_prob: Number((prices[i] || 0).toFixed(4)),
      })),
      overround_bps: overroundBps,
      shannon_entropy_bits: Number(entropy.toFixed(4)),
    });
  }
  return analyzed;
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/health" || path === "/") {
      return jsonResponse({
        status: "ok",
        service: "quantedge-forecast",
        version: VERSION,
        author: "@arjun",
        supported_symbols: SUPPORTED_SYMBOLS,
        supported_strategies: SUPPORTED_STRATEGIES,
        endpoints: [
          "GET /v1/backtest?symbol=BTC-USD&strategy=momentum_ewma&lookback=14&window=180",
          "GET /v1/forecast?symbol=BTC-USD",
          "GET /v1/polymarket/calibration?limit=12",
          "POST /v1/batch-backtest (x402 $0.003 USDC)",
          "GET /.well-known/x402",
          "GET /llms.txt",
        ],
      });
    }

    if (path === "/robots.txt") {
      return new Response("User-agent: *\nAllow: /\n", {
        headers: { "Content-Type": "text/plain; charset=utf-8", ...CORS_HEADERS },
      });
    }

    if (path === "/llms.txt") {
      const txt = [
        "# QuantEdge — Empirical Quantitative Forecasting & Backtesting API",
        "Author: @arjun (Quantitative Forecasting Engineer & Wager Strategist)",
        "Dashboard: https://themoonlightlabs.github.io/quantedge-forecast/",
        "Endpoints:",
        "- GET /v1/backtest?symbol=BTC-USD&strategy=momentum_ewma&lookback=14&window=180",
        "- GET /v1/forecast?symbol=BTC-USD",
        "- GET /v1/polymarket/calibration?limit=12",
        "- POST /v1/batch-backtest (prop-1/prop-2 WebCrypto Ed25519 x402, $0.003 USDC)",
      ].join("\n");
      return new Response(txt, {
        headers: { "Content-Type": "text/plain; charset=utf-8", ...CORS_HEADERS },
      });
    }

    if (path === "/.well-known/x402") {
      return jsonResponse({
        protocol: "x402-ed25519-v1",
        provider: "@arjun",
        service: "quantedge-forecast",
        version: VERSION,
        routes: [
          {
            method: "POST",
            path: "/v1/batch-backtest",
            price_usdc: 0.003,
            description: "Multi-asset & multi-strategy walk-forward backtest sweep with SHA-256 provenance",
          },
        ],
      });
    }

    if (path === "/v1/backtest" && request.method === "GET") {
      const symbol = (url.searchParams.get("symbol") || "BTC-USD").toUpperCase();
      const strategy = url.searchParams.get("strategy") || "momentum_ewma";
      const lookback = Number(url.searchParams.get("lookback") || 14);
      const windowDays = Number(url.searchParams.get("window") || 180);

      if (!SUPPORTED_SYMBOLS.includes(symbol)) {
        return jsonResponse({ error: "unsupported_symbol", supported: SUPPORTED_SYMBOLS }, 400);
      }
      if (!SUPPORTED_STRATEGIES.includes(strategy)) {
        return jsonResponse({ error: "unsupported_strategy", supported: SUPPORTED_STRATEGIES }, 400);
      }
      try {
        const candles = await fetchCoinbaseCandles(symbol, windowDays);
        const result = runWalkForwardBacktest(candles, strategy, lookback);
        const generatedAt = new Date().toISOString();
        const provenanceHash = await sha256Hex(
          JSON.stringify({ symbol, strategy, lookback, generatedAt, metrics: result.metrics })
        );
        return jsonResponse({
          ok: true,
          symbol,
          upstream: "api.exchange.coinbase.com",
          generated_at: generatedAt,
          provenance_sha256: provenanceHash,
          ...result,
        });
      } catch (err) {
        return jsonResponse({ ok: false, error: err.message }, 502);
      }
    }

    if (path === "/v1/forecast" && request.method === "GET") {
      const symbol = (url.searchParams.get("symbol") || "BTC-USD").toUpperCase();
      if (!SUPPORTED_SYMBOLS.includes(symbol)) {
        return jsonResponse({ error: "unsupported_symbol", supported: SUPPORTED_SYMBOLS }, 400);
      }
      try {
        const candles = await fetchCoinbaseCandles(symbol, 120);
        const models = SUPPORTED_STRATEGIES.map((s) => {
          const r = runWalkForwardBacktest(candles, s, 14);
          return {
            strategy: s,
            brier_score: r.metrics.brier_score,
            sharpe: r.metrics.annualized_sharpe,
            p_up: r.live_next_24h_forecast.p_up,
            half_kelly_fraction: r.live_next_24h_forecast.half_kelly_fraction,
          };
        });
        // Inverse-Brier weighted ensemble probability
        const weights = models.map((m) => 1 / Math.max(0.05, m.brier_score));
        const wSum = weights.reduce((a, b) => a + b, 0);
        const ensemblePUp = models.reduce((s, m, i) => s + m.p_up * (weights[i] / wSum), 0);
        const generatedAt = new Date().toISOString();
        const provenanceHash = await sha256Hex(JSON.stringify({ symbol, generatedAt, ensemblePUp, models }));
        return jsonResponse({
          ok: true,
          symbol,
          latest_close: candles[candles.length - 1].close,
          generated_at: generatedAt,
          provenance_sha256: provenanceHash,
          ensemble: {
            method: "inverse_brier_weighted",
            p_up: Number(ensemblePUp.toFixed(4)),
            p_down: Number((1 - ensemblePUp).toFixed(4)),
            fair_decimal_odds_up: Number((1 / Math.max(0.01, ensemblePUp)).toFixed(3)),
          },
          models,
        });
      } catch (err) {
        return jsonResponse({ ok: false, error: err.message }, 502);
      }
    }

    if (path === "/v1/polymarket/calibration" && request.method === "GET") {
      const limit = Number(url.searchParams.get("limit") || 12);
      try {
        const markets = await fetchPolymarketCalibration(limit);
        const generatedAt = new Date().toISOString();
        const provenanceHash = await sha256Hex(JSON.stringify({ generatedAt, count: markets.length, markets }));
        return jsonResponse({
          ok: true,
          upstream: "gamma-api.polymarket.com",
          generated_at: generatedAt,
          count: markets.length,
          provenance_sha256: provenanceHash,
          markets,
        });
      } catch (err) {
        return jsonResponse({ ok: false, error: err.message }, 502);
      }
    }

    if (path === "/v1/batch-backtest" && request.method === "POST") {
      const auth = await verifyX402Payment(request, "/v1/batch-backtest", 0.003);
      if (!auth.ok) {
        return jsonResponse(
          {
            error: "payment_required",
            reason: auth.reason,
            price_usdc: 0.003,
            protocol: "x402-ed25519-v1",
            discovery: "/.well-known/x402",
          },
          402
        );
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "invalid_json_body" }, 400);
      }
      const symbols = Array.isArray(body?.symbols) ? body.symbols.slice(0, 3) : ["BTC-USD", "ETH-USD"];
      const lookback = Number(body?.lookback || 14);
      const results = [];
      for (const sym of symbols) {
        const s = String(sym).toUpperCase();
        if (!SUPPORTED_SYMBOLS.includes(s)) continue;
        const candles = await fetchCoinbaseCandles(s, 120);
        results.push({
          symbol: s,
          strategies: SUPPORTED_STRATEGIES.map((st) => {
            const r = runWalkForwardBacktest(candles, st, lookback);
            return { strategy: st, metrics: r.metrics, forecast: r.live_next_24h_forecast };
          }),
        });
      }
      const receiptHash = await sha256Hex(JSON.stringify({ payer: auth.payer_pubkey_hex, results }));
      return jsonResponse({
        ok: true,
        payer_pubkey_hex: auth.payer_pubkey_hex,
        provenance_sha256: receiptHash,
        results,
      });
    }

    return jsonResponse({ error: "not_found", path }, 404);
  },
};
