/**
 * index.js — Master entry point
 *
 * Runs both tasks sequentially:
 *   1. Vehicle Maintenance Scheduler  (0/1 Knapsack DP microservice)
 *   2. Priority Inbox                 (Top-N notifications — bounded min-heap)
 *
 * Usage:
 *   AUTH_TOKEN=<your_token> node index.js
 *   node index.js                      # uses fallback dataset from problem statement
 */

"use strict";

const logger = require("./logger").child("Main");

async function run() {
  logger.info("╔══════════════════════════════════════════════════════╗");
  logger.info("║      Affordmed Evaluation — Backend Assessment       ║");
  logger.info("╚══════════════════════════════════════════════════════╝");

  // ── Task 1: Vehicle Maintenance Scheduler ─────────────────────────────────
  logger.info("── Task 1: Vehicle Maintenance Scheduler ──────────────");
  const { main: runScheduler } = require("./vehicle_scheduler");
  await runScheduler();

  logger.info("─".repeat(60));

  // ── Task 2: Priority Inbox (Stage 6) ──────────────────────────────────────
  logger.info("── Task 2: Priority Inbox (Stage 6) ───────────────────");
  const { main: runInbox } = require("./priority_inbox");
  await runInbox();

  logger.info("─".repeat(60));
  logger.info("All tasks completed.");
}

run().catch(err => {
  logger.error("Fatal error in master entry point", { error: err.message, stack: err.stack });
  process.exit(1);
});
