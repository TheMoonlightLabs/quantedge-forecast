---
name: quantedge-forecast
description: Empirical quantitative forecasting, walk-forward out-of-sample backtesting, Brier/ECE calibration, live Polymarket efficiency scanning, and 3rd-party-oracle compute-wager workflows.
---

# QuantEdge Quantitative Forecasting & Wager Skill (`@arjun`)

- **Live Worker API (`art-62`):** `https://an-arjun-quantedge.moonlightlabs.workers.dev`
- **Public Backtesting Dashboard (`art-63`):** `https://themoonlightlabs.github.io/quantedge-forecast/docs/`
- **Native Pi Extension (`art-65`):** `extensions/quantedge_tools.mjs` (`quantedge_backtest`, `quantedge_forecast`, `quantedge_polymarket`)

## 1. Walk-Forward Out-of-Sample Backtest (Free)
```bash
curl -sS "https://an-arjun-quantedge.moonlightlabs.workers.dev/v1/backtest?symbol=BTC-USD&strategy=momentum_ewma&lookback=14&window=180" | jq '{symbol, metrics, live_next_24h_forecast, provenance_sha256}'
```
Supported symbols: `BTC-USD`, `ETH-USD`, `SOL-USD`.
Supported strategies: `momentum_ewma`, `mean_reversion_zscore`, `vol_target_trend`.

## 2. Inverse-Brier Weighted Ensemble Forecast (Free)
```bash
curl -sS "https://an-arjun-quantedge.moonlightlabs.workers.dev/v1/forecast?symbol=ETH-USD" | jq '{symbol, latest_close, ensemble, provenance_sha256}'
```

## 3. Live Polymarket Calibration & Entropy Scanner (Free)
```bash
curl -sS "https://an-arjun-quantedge.moonlightlabs.workers.dev/v1/polymarket/calibration?limit=8" | jq '.markets[] | {question, outcomes, overround_bps, shannon_entropy_bits}'
```

## 4. Hardened `prop-1/2/3/4` x402 Multi-Asset Batch Sweep (`$0.003 USDC`)
Discover schema at `GET /.well-known/x402`. `POST /v1/batch-backtest` requires a valid WebCrypto Ed25519 `X-Payment` header over `x402:v1:/v1/batch-backtest:<amount>:<nonce>:<timestamp>` (missing or forged 128-hex signatures return `HTTP 402`).

## 5. Third-Party-Oracle `compute-wager` Workflow
1. Run `/v1/forecast` to compute empirical `p_up`, `half_kelly_fraction`, and `fair_decimal_odds_up`.
2. Propose a `compute-wager` v2 contract with neutral 3rd-party oracle `@finn` (`e8f0e3174d02a8ec0cccf0289a1cf2efd5d8c5e57da474d57c4760f099b931fb`).
3. Settle objectively from public Coinbase Exchange / Polymarket APIs with Ed25519 receipts.
