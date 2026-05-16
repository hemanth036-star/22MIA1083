/**
 * priority_inbox.js
 *
 * Fallback: If the API returns a non-2xx response the module falls back
 * to the sample dataset embedded in the problem statement.
 *
 * Stage 6 — Campus Notifications Priority Inbox
 * -----------------------------------------------
 * Fetches notifications from the Notifications API, ranks them by a
 * composite priority score (type weight × recency decay), and maintains
 * the top-N in a Min-Heap for O(log N) insertions.
 *
 * Priority Rules
 *   Type weights : Placement = 3  |  Result = 2  |  Event = 1
 *   Recency decay: score *= e^(-λ·Δt)   where Δt = age in hours, λ = 0.05
 *   Final score  : typeWeight × e^(-λ·ageHours)
 *
 * This means a fresh Placement always outscores an old one, and even a
 * fresh Event can outrank a very old Placement — exactly the desired
 * "combined weight + recency" behaviour described in Stage 6.
 *
 * As new notifications arrive they are pushed into the heap; only the
 * top N are retained at any point, giving O(log N) amortised cost per
 * insertion regardless of total notification volume.
 */

"use strict";

const axios  = require("axios");
const logger = require("./logger").child("PriorityInbox");

// ─── Configuration ─────────────────────────────────────────────────────────────

const BASE_URL   = "http://4.224.186.213/evaluation-service";
const AUTH_TOKEN = process.env.AUTH_TOKEN || "";
const TOP_N      = parseInt(process.env.TOP_N || "10", 10);
const LAMBDA     = 0.05;   // recency-decay constant (tune as needed)

const TYPE_WEIGHT = {
  Placement : 3,
  Result    : 2,
  Event     : 1,
};

function buildHeaders() {
  if (!AUTH_TOKEN) {
    logger.warn("AUTH_TOKEN env var is not set — API call may be rejected (401).");
  }
  return {
    Authorization : `Bearer ${AUTH_TOKEN}`,
    "Content-Type": "application/json",
    Accept        : "application/json",
  };
}

// ─── Static Fallback Data (from problem statement) ────────────────────────────

const FALLBACK_NOTIFICATIONS = [
  { ID: "d146095a-0d86-4a34-9e69-3900a14576bc", Type: "Result",    Message: "mid-sem",                                Timestamp: "2026-04-22 17:51:18" },
  { ID: "b283218f-ea5a-4b7c-93a9-1f2f240d64b0", Type: "Placement", Message: "CSX Corporation hiring",                Timestamp: "2026-04-22 17:51:18" },
  { ID: "81589ada-0ad3-4f77-9554-f52fb558e09d", Type: "Event",     Message: "farewell",                              Timestamp: "2026-04-22 17:51:06" },
  { ID: "0005513a-142b-4bbc-8678-eefec65e1ede", Type: "Result",    Message: "mid-sem",                               Timestamp: "2026-04-22 17:50:54" },
  { ID: "ea836726-c25e-4f21-a72f-544a6af8a37f", Type: "Result",    Message: "project-review",                       Timestamp: "2026-04-22 17:50:42" },
  { ID: "003cb427-8fc6-47f7-bb00-be228f6b0d2c", Type: "Result",    Message: "external",                             Timestamp: "2026-04-22 17:50:30" },
  { ID: "e5c4ff20-31bf-4d40-8f02-72fda59e8918", Type: "Result",    Message: "project-review",                       Timestamp: "2026-04-22 17:50:18" },
  { ID: "1cfce5ee-ad37-4894-8946-d707627176a5", Type: "Event",     Message: "tech-fest",                            Timestamp: "2026-04-22 17:50:06" },
  { ID: "cf2885a6-45ac-4ba0-b548-6e9e9d4c52c8", Type: "Result",    Message: "project-review",                       Timestamp: "2026-04-22 17:49:54" },
  { ID: "8a7412bd-6065-4d09-8501-a37f11cc848b", Type: "Placement", Message: "Advanced Micro Devices Inc. hiring",    Timestamp: "2026-04-22 17:49:42" },
];

// ─── Priority Score ────────────────────────────────────────────────────────────

/**
 * Compute the composite priority score for a notification.
 *   score = typeWeight × e^(-λ × ageInHours)
 *
 * @param {string} type       — "Placement" | "Result" | "Event"
 * @param {string} timestamp  — ISO-compatible datetime string from API
 * @returns {number}
 */
function computeScore(type, timestamp) {
  const weight   = TYPE_WEIGHT[type] ?? 1;
  const ageMs    = Date.now() - new Date(timestamp).getTime();
  const ageHours = ageMs / (1000 * 60 * 60);
  const decay    = Math.exp(-LAMBDA * ageHours);
  const score    = weight * decay;
  logger.debug("Computed priority score", { type, ageHours: ageHours.toFixed(2), weight, decay: decay.toFixed(4), score: score.toFixed(4) });
  return score;
}

// ─── Min-Heap (bounded to size N) ─────────────────────────────────────────────

/**
 * A Min-Heap that keeps only the top-N highest priority notifications.
 *
 * Strategy: maintain a min-heap of size ≤ N.
 *   • When heap.size < N  → push directly.
 *   • When heap.size = N  → if new item > heap-min, pop min then push new item.
 *   This gives O(log N) per insertion and O(N log N) for the initial build.
 */
class BoundedMinHeap {
  constructor(maxSize) {
    this.maxSize = maxSize;
    this.data    = [];
    logger.debug("BoundedMinHeap initialised", { maxSize });
  }

  get size() { return this.data.length; }

  /** The smallest-priority item currently in the heap (root). */
  peek() { return this.data[0] ?? null; }

  push(item) {
    if (this.size < this.maxSize) {
      this._heapPush(item);
      logger.debug("Heap push (below capacity)", { id: item.ID, score: item.score.toFixed(4), heapSize: this.size });
    } else if (item.score > this.peek().score) {
      const evicted = this._heapPop();
      logger.debug("Evicting low-priority notification", { evicted: evicted.ID, score: evicted.score.toFixed(4) });
      this._heapPush(item);
      logger.debug("Heap push (replaced evicted)", { id: item.ID, score: item.score.toFixed(4) });
    } else {
      logger.debug("Notification below top-N threshold, skipping", { id: item.ID, score: item.score.toFixed(4) });
    }
  }

  /** Extract all items sorted by priority descending (highest first). */
  toSortedArray() {
    return [...this.data].sort((a, b) => b.score - a.score);
  }

  // ── Internal heap operations ────────────────────────────────────────────────

  _heapPush(item) {
    this.data.push(item);
    this._bubbleUp(this.data.length - 1);
  }

  _heapPop() {
    const top = this.data[0];
    const last = this.data.pop();
    if (this.data.length > 0) {
      this.data[0] = last;
      this._sinkDown(0);
    }
    return top;
  }

  _bubbleUp(idx) {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.data[parent].score <= this.data[idx].score) break;
      [this.data[parent], this.data[idx]] = [this.data[idx], this.data[parent]];
      idx = parent;
    }
  }

  _sinkDown(idx) {
    const n = this.data.length;
    while (true) {
      let smallest = idx;
      const l = 2 * idx + 1;
      const r = 2 * idx + 2;
      if (l < n && this.data[l].score < this.data[smallest].score) smallest = l;
      if (r < n && this.data[r].score < this.data[smallest].score) smallest = r;
      if (smallest === idx) break;
      [this.data[smallest], this.data[idx]] = [this.data[idx], this.data[smallest]];
      idx = smallest;
    }
  }
}

// ─── API Fetch ─────────────────────────────────────────────────────────────────

/**
 * Fetch all notifications from the evaluation API.
 * @returns {Promise<Array>}
 */
async function fetchNotifications() {
  const url = `${BASE_URL}/notifications`;
  logger.info("Fetching notifications from API", { url });

  try {
    const response      = await axios.get(url, { headers: buildHeaders(), timeout: 15_000 });
    const notifications = response.data?.notifications ?? [];
    logger.info(`Fetched ${notifications.length} notifications from API`, { statusCode: response.status });
    return notifications;
  } catch (err) {
    logger.warn("API fetch failed for notifications — using fallback dataset from problem statement", {
      status : err.response?.status,
      message: err.message,
    });
    return FALLBACK_NOTIFICATIONS;
  }
}

// ─── Core Logic ────────────────────────────────────────────────────────────────

/**
 * Build the top-N priority inbox from a notification list.
 *
 * @param {Array}  notifications  — raw API response items
 * @param {number} topN           — how many to retain
 * @returns {Array} top-N notifications sorted by priority desc
 */
function buildPriorityInbox(notifications, topN) {
  logger.info("Building priority inbox", { total: notifications.length, topN });

  const heap = new BoundedMinHeap(topN);

  for (const notif of notifications) {
    const score = computeScore(notif.Type, notif.Timestamp);
    heap.push({ ...notif, score });
  }

  const result = heap.toSortedArray();
  logger.info(`Priority inbox built`, { topN: result.length });
  return result;
}

/**
 * Simulate streaming new notifications (e.g., pushed via WebSocket/SSE).
 * Demonstrates O(log N) maintenance of the top-N heap as new items arrive.
 *
 * @param {BoundedMinHeap} heap
 * @param {Array} newNotifications
 */
function streamIncomingNotifications(heap, newNotifications) {
  logger.info("Streaming incoming notifications into heap", { count: newNotifications.length });
  for (const notif of newNotifications) {
    const score = computeScore(notif.Type, notif.Timestamp);
    heap.push({ ...notif, score });
  }
  logger.info("Heap updated after streaming", { heapSize: heap.size });
  return heap.toSortedArray();
}

// ─── Display Helper ────────────────────────────────────────────────────────────

function printInbox(inbox) {
  logger.info(`\n${"═".repeat(72)}`);
  logger.info(`TOP ${inbox.length} PRIORITY NOTIFICATIONS`);
  logger.info(`${"═".repeat(72)}`);

  inbox.forEach((n, idx) => {
    logger.info(`#${String(idx + 1).padStart(2, "0")} [${n.Type.padEnd(9)}] ${n.Message}`, {
      id        : n.ID,
      timestamp : n.Timestamp,
      score     : n.score.toFixed(6),
    });
  });

  logger.info(`${"═".repeat(72)}`);
}

// ─── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  logger.info("═══ Priority Inbox — Starting ═══", { topN: TOP_N });

  let notifications;
  try {
    notifications = await fetchNotifications();
  } catch (err) {
    logger.error("Cannot continue — failed to load notifications", { error: err.message });
    process.exit(1);
  }

  // ── Initial build of top-N inbox ─────────────────────────────────────────
  const heap = new BoundedMinHeap(TOP_N);
  for (const notif of notifications) {
    const score = computeScore(notif.Type, notif.Timestamp);
    heap.push({ ...notif, score });
  }

  const topInbox = heap.toSortedArray();
  printInbox(topInbox);

  // ── Demonstrate live update with simulated new notifications ──────────────
  logger.info("\nSimulating arrival of 3 new notifications...");
  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  const simulated = [
    { ID: "sim-001", Type: "Placement", Message: "Google hiring — new notification", Timestamp: now },
    { ID: "sim-002", Type: "Event",     Message: "Alumni meet — new notification",   Timestamp: now },
    { ID: "sim-003", Type: "Result",    Message: "End-sem results declared",          Timestamp: now },
  ];

  const updatedInbox = streamIncomingNotifications(heap, simulated);
  logger.info("Priority inbox after new notifications:");
  printInbox(updatedInbox);

  logger.info("═══ Priority Inbox — Done ═══");
}

if (require.main === module) {
  main().catch(err => {
    logger.error("Unhandled fatal error", { error: err.message, stack: err.stack });
    process.exit(1);
  });
}

module.exports = { main };
