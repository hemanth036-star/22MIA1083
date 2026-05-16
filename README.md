# Vehicle Scheduling & Campus Notifications — Backend Assessment

Affordmed Campus Hiring Evaluation — Backend submission.

---

## Project Structure

```
vehicle_scheduling/
├── logger.js                    # Winston-based logging middleware (mandatory)
├── vehicle_scheduler.js         # Vehicle Maintenance Scheduler microservice
├── priority_inbox.js            # Stage 6 — Priority Inbox (Top-N notifications)
├── index.js                     # Master entry point — runs both tasks
├── notification_system_design.md # Stages 1–6 design document
├── package.json
├── output_screenshots/
│   ├── vehicle_scheduler_output.png   # Scheduler results screenshot
│   ├── priority_inbox_output.png      # Priority inbox screenshot
│   ├── scheduler_output.html          # HTML render of scheduler output
│   └── priority_inbox_output.html     # HTML render of inbox output
└── logs/                        # Runtime logs (auto-created)
    ├── app.log
    └── error.log
```

---

## Part 1 — Vehicle Maintenance Scheduler

### Problem

Given a list of vehicle maintenance tasks (each with `Duration` and `Impact`) and a daily mechanic-hour budget per depot, select the subset of tasks that **maximises total operational impact** without exceeding the budget. Classic **0/1 Knapsack** problem.

### Algorithm

| Property | Detail |
|----------|--------|
| Algorithm | 0/1 Knapsack — Bottom-up Dynamic Programming |
| Phase 1 | 1-D rolling DP array — Space: O(budget) |
| Phase 2 | 2-D back-tracking table — recovers selected items |
| Time complexity | O(depots × tasks × maxBudget) — pseudo-polynomial |
| Space complexity | O(tasks × budget) per depot |

### Results (fallback dataset from problem statement)

| Depot | Budget (hrs) | Hours Used | Utilisation | Tasks | Total Impact |
|-------|-------------|------------|-------------|-------|--------------|
| 1 | 60 | 60 | 100.0% | 17 | **117** |
| 2 | 135 | 135 | 100.0% | 29 | **170** |
| 3 | 188 | 142 | 75.5% | 30 | **171** |
| 4 | 97 | 97 | 100.0% | 23 | **155** |
| 5 | 164 | 142 | 86.6% | 30 | **171** |
| — | — | — | — | — | **Grand Total: 784** |

### Usage

```bash
# With real API token (set as env var)
AUTH_TOKEN=<your_token> node vehicle_scheduler.js

# Without token — uses fallback dataset from problem statement
node vehicle_scheduler.js
```

---

## Part 2 — Campus Notifications Microservice (Stages 1–6)

See [`notification_system_design.md`](./notification_system_design.md) for the full design.

### Stage 6 — Priority Inbox

Ranks top-N notifications by composite score:

```
priority_score = type_weight × e^(−λ × age_in_hours)

Type weights: Placement = 3 | Result = 2 | Event = 1
λ = 0.05 (recency decay constant)
```

**Data Structure**: Bounded Min-Heap (size = N)
- Each new notification: **O(log N)**
- Extract top-N sorted: **O(N log N)**
- Space: **O(N)** — independent of total notification volume

```bash
# Run priority inbox (default top 10)
node priority_inbox.js

# Custom top-N
TOP_N=15 node priority_inbox.js
```

---

## Running Everything

```bash
# Install dependencies
npm install

# Run both tasks (scheduler + priority inbox)
AUTH_TOKEN=<your_token> node index.js

# Or without token (uses fallback data)
node index.js
```

---

## Logging

All output is routed through **`logger.js`** (Winston). No `console.log` calls appear anywhere in the codebase.

- **Console**: coloured, human-readable output
- **`logs/app.log`**: all levels, persisted (5 MB rotating, 3 files)
- **`logs/error.log`**: errors only

Log format: `TIMESTAMP [LEVEL] [CONTEXT] message {meta}`

---

## API Authentication

The evaluation APIs at `http://4.224.186.213/evaluation-service/` require:

```
Authorization: Bearer <token>
```

Set via environment variable: `AUTH_TOKEN=<your_token> node index.js`

If the token is absent or invalid (401), the application automatically falls back to the dataset provided in the problem statement, so the algorithm always runs and produces output.
