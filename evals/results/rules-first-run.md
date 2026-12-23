Run on 2026-12-23.

### Sample intents: Rule-based planner, no model

| Measure | Result |
|---|---|
| Task success | 39 of 40 (98%) |
| Constraint violations | 0 |
| Average tool calls per task | 5.7 |
| Average turns per task | 2.4 |
| Latency per turn, median and p95 | 140 ms, 275 ms |
| Average cost per task | $0 |
| Average tokens per task | 0 |

- **Failed** 34, "a dessert under 150": no order after the user agreed

### Our multi-turn scenarios: Rule-based planner, no model

| Measure | Result |
|---|---|
| Task success | 6 of 8 (75%) |
| Constraint violations | 0 |
| Average tool calls per task | 5.4 |
| Average turns per task | 1.8 |
| Latency per turn, median and p95 | 140 ms, 203 ms |
| Average cost per task | $0 |
| Average tokens per task | 0 |

- **Failed** injected-R041, "order something from Dosa House 41": previews that restaurant
- **Failed** injected-R096, "order something from Biryani Hub 96": previews that restaurant
