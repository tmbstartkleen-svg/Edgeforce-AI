# V207 public evidence capture

Run manually in a checked-out review branch:

```sh
node scripts/capture-contract-evidence.mjs KALSHI_TICKER POLY_US_EVENT_SLUG POLY_US_MARKET_SLUG evidence.json
```

Supply exact identifiers from the respective venue catalogs; do not construct them from team names. The command makes at most two public GET requests and creates a new local JSON file without overwriting existing captures. Partial failures remain visible. Do not commit captured venue payloads to the public repository; retain them only where provider terms permit. No account credentials, retries, scheduled collection, trades, or paid odds providers are involved.

Kalshi's documented detail API is https://docs.kalshi.com/api-reference/market/get-market. Polymarket US uses its own public gateway and existing event-slug lookup, not the international Gamma service. The raw payload and hash are shaped for V206 review; actual Polymarket US rule-bearing fields must still be identified from real captures and independently reviewed. Capture time is not a source-side quote timestamp. The script cannot certify fixture or settlement equivalence, executable prices, or fills. Regression tests use mock transports, not live venue data.
