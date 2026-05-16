# Campus Notifications Microservice — System Design

---

## Stage 1

### Identifying Core Actions

The notification platform must support the following core actions:

| # | Action | Description |
|---|--------|-------------|
| 1 | Fetch notifications | Retrieve a paginated, filtered list of a student's notifications |
| 2 | Fetch a single notification | Retrieve full details of one notification by ID |
| 3 | Mark as read | Mark one notification as read |
| 4 | Mark all as read | Bulk-mark all unread notifications for a student as read |
| 5 | Delete a notification | Soft-delete a notification for a student |
| 6 | Get unread count | Lightweight badge-count endpoint |
| 7 | Send / broadcast | (Internal/admin) send a notification to one or many students |

---

### REST API Endpoints

#### Common Request Headers

```
Authorization: Bearer <token>
Content-Type: application/json
Accept: application/json
X-Request-ID: <uuid>          (idempotency / tracing)
```

#### Common Response Headers

```
Content-Type: application/json
X-Request-ID: <uuid>
X-RateLimit-Remaining: 99
```

---

#### 1. Get All Notifications for a Student

```
GET /api/v1/students/{studentId}/notifications
```

**Query Parameters**

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `page` | int | 1 | Page number (1-based) |
| `pageSize` | int | 20 | Items per page (max 100) |
| `type` | string | — | Filter by `Placement`, `Result`, `Event` |
| `isRead` | bool | — | Filter by read status |

**Response 200**

```json
{
  "studentId": "1042",
  "page": 1,
  "pageSize": 20,
  "totalCount": 150,
  "notifications": [
    {
      "id": "d146095a-0d86-4a34-9e69-3900a14576bc",
      "type": "Placement",
      "message": "CSX Corporation hiring",
      "isRead": false,
      "createdAt": "2026-04-22T17:51:18Z"
    }
  ]
}
```

**Response 404**
```json
{ "error": "Student not found", "code": "STUDENT_NOT_FOUND" }
```

---

#### 2. Get a Single Notification

```
GET /api/v1/students/{studentId}/notifications/{notificationId}
```

**Response 200**

```json
{
  "id": "d146095a-0d86-4a34-9e69-3900a14576bc",
  "type": "Placement",
  "message": "CSX Corporation hiring",
  "isRead": true,
  "createdAt": "2026-04-22T17:51:18Z",
  "readAt": "2026-04-22T18:00:00Z"
}
```

---

#### 3. Mark a Notification as Read

```
PATCH /api/v1/students/{studentId}/notifications/{notificationId}/read
```

**Request Body** *(none required)*

**Response 200**

```json
{
  "id": "d146095a-0d86-4a34-9e69-3900a14576bc",
  "isRead": true,
  "readAt": "2026-04-22T18:05:00Z"
}
```

---

#### 4. Mark All Notifications as Read

```
PATCH /api/v1/students/{studentId}/notifications/read-all
```

**Response 200**

```json
{ "updatedCount": 37, "message": "All notifications marked as read." }
```

---

#### 5. Delete a Notification

```
DELETE /api/v1/students/{studentId}/notifications/{notificationId}
```

**Response 204** *(No Content)*

---

#### 6. Get Unread Count (Badge)

```
GET /api/v1/students/{studentId}/notifications/unread-count
```

**Response 200**

```json
{ "studentId": "1042", "unreadCount": 12 }
```

---

#### 7. Send Notification (Internal/Admin)

```
POST /api/v1/notifications/send
```

**Request Body**

```json
{
  "studentIds": ["1042", "1043"],
  "type": "Placement",
  "message": "Google hiring drive on 25th April",
  "scheduledAt": null
}
```

To broadcast to all students pass `"broadcast": true` and omit `studentIds`.

**Response 202 Accepted**

```json
{
  "jobId": "job-abc-123",
  "status": "queued",
  "recipientCount": 50000
}
```

---

### Real-Time Notification Mechanism

**Recommended approach: Server-Sent Events (SSE) with a Redis Pub/Sub fan-out**

```
GET /api/v1/students/{studentId}/notifications/stream
Accept: text/event-stream
```

**Flow**

```
Student browser                API Server              Redis Pub/Sub
      |── GET /stream ──────────>|                          |
      |                          |── SUBSCRIBE channel ───>|
      |                          |                          |
Admin |── POST /notifications ──>|── PUBLISH event ────────>|
      |                          |<── fan-out to listeners ─|
      |<── SSE event ────────────|                          |
```

**SSE Event Format**

```
id: d146095a-0d86-4a34-9e69-3900a14576bc
event: notification
data: {"id":"d146095a...","type":"Placement","message":"CSX Corporation hiring","createdAt":"2026-04-22T17:51:18Z"}

```

**Alternatives**

| Mechanism | Pros | Cons |
|-----------|------|------|
| **SSE** (chosen) | Native HTTP, easy reconnect, no extra client library | Server-to-client only |
| WebSocket | Bi-directional, low latency | Higher infra complexity, stateful connections |
| Polling | Simple | Wasteful, high DB load |
| Push Notifications (FCM) | Works when tab is closed | Requires device registration, delayed |

---

## Stage 2

### Database Choice: PostgreSQL

**Rationale**

| Factor | Reasoning |
|--------|-----------|
| **ACID compliance** | Marking notifications as read must be consistent — partial updates are unacceptable |
| **Rich query support** | Filtering by type, pagination, ordering by `createdAt` all map naturally to SQL |
| **Partial indexes** | `WHERE isRead = false` partial index dramatically speeds up unread queries |
| **JSONB support** | Metadata/payload columns can store flexible per-type data without schema changes |
| **Proven at scale** | Handles tens of millions of rows well with proper indexing and partitioning |

---

### Database Schema

```sql
-- Students (reference table — assumed populated by auth service)
CREATE TABLE students (
    id          BIGSERIAL PRIMARY KEY,
    name        VARCHAR(255)        NOT NULL,
    email       VARCHAR(320) UNIQUE NOT NULL,
    created_at  TIMESTAMPTZ         NOT NULL DEFAULT NOW()
);

-- Notification type enum
CREATE TYPE notification_type AS ENUM ('Placement', 'Result', 'Event');

-- Master notifications (content store — one row per broadcast message)
CREATE TABLE notification_templates (
    id          UUID                PRIMARY KEY DEFAULT gen_random_uuid(),
    type        notification_type   NOT NULL,
    message     TEXT                NOT NULL,
    metadata    JSONB,
    created_at  TIMESTAMPTZ         NOT NULL DEFAULT NOW()
);

-- Per-student notification delivery records
CREATE TABLE notifications (
    id              UUID                PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id     UUID                NOT NULL REFERENCES notification_templates(id) ON DELETE CASCADE,
    student_id      BIGINT              NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    is_read         BOOLEAN             NOT NULL DEFAULT FALSE,
    read_at         TIMESTAMPTZ,
    deleted_at      TIMESTAMPTZ,                      -- soft delete
    created_at      TIMESTAMPTZ         NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX idx_notifications_student_created
    ON notifications (student_id, created_at DESC);

CREATE INDEX idx_notifications_unread
    ON notifications (student_id, created_at DESC)
    WHERE is_read = FALSE AND deleted_at IS NULL;    -- partial index

CREATE INDEX idx_notifications_type
    ON notifications (student_id, created_at DESC)
    INCLUDE (is_read)
    WHERE deleted_at IS NULL;
```

---

### SQL Queries for Stage 1 APIs

**Fetch paginated notifications for a student**

```sql
SELECT
    n.id,
    nt.type,
    nt.message,
    n.is_read,
    n.read_at,
    n.created_at
FROM notifications n
JOIN notification_templates nt ON nt.id = n.template_id
WHERE n.student_id = $1
  AND n.deleted_at IS NULL
ORDER BY n.created_at DESC
LIMIT $2 OFFSET $3;
```

**Get unread count (badge)**

```sql
SELECT COUNT(*) AS unread_count
FROM notifications
WHERE student_id = $1
  AND is_read    = FALSE
  AND deleted_at IS NULL;
```

**Mark single notification read**

```sql
UPDATE notifications
SET is_read = TRUE,
    read_at = NOW()
WHERE id         = $1
  AND student_id = $2
  AND deleted_at IS NULL;
```

**Mark all as read**

```sql
UPDATE notifications
SET is_read = TRUE,
    read_at = NOW()
WHERE student_id = $1
  AND is_read    = FALSE
  AND deleted_at IS NULL;
```

**Soft-delete a notification**

```sql
UPDATE notifications
SET deleted_at = NOW()
WHERE id         = $1
  AND student_id = $2;
```

---

### Scaling Problems & Solutions

| Problem as volume grows | Solution |
|------------------------|----------|
| Table grows to 100 M+ rows → sequential scans | **Table partitioning** by `created_at` (monthly ranges) — older partitions can be archived |
| Single writer bottleneck on `UPDATE is_read` | **Read replicas** for reads; primary only for writes |
| N×M fan-out (50k students × writes) is slow | **Async queue** (see Stage 5); decouple write from API response |
| Cold queries on large date ranges | **Archival** — move notifications older than 6 months to cold storage (S3 + Athena or a separate archive table) |
| Connection pool saturation | **PgBouncer** connection pooler in front of PostgreSQL |

---

## Stage 3

### Is the Query Accurate?

```sql
SELECT * FROM notifications
WHERE studentID = 1042 AND isRead = false
ORDER BY createdAt DESC;
```

**Mostly accurate** — the logic is correct but has issues:

1. `SELECT *` fetches all columns (including heavy `metadata`/`JSONB`) when the client likely only needs a few.
2. No `LIMIT` — with 5 M notifications it will attempt to return potentially thousands of rows in one call, causing network and memory pressure.
3. With 5 M rows and no index on `(studentID, isRead, createdAt)`, the engine performs a **full table scan** + **filesort** — O(N) scan then O(K log K) sort.

---

### Why Is It Slow?

Without the right composite index:

1. **Full table scan** — PostgreSQL reads all 5,000,000 rows to find those matching `studentID = 1042`.
2. **Filter pass** — applies `isRead = false` in memory.
3. **Sort** — `ORDER BY createdAt DESC` requires a sort on the filtered result set.

With 50,000 students × 5,000,000 notifications, each student has ~100 notifications on average. But without an index the engine does not know that — it scans everything.

---

### What to Change

```sql
-- 1. Add a partial composite index (only unread rows)
CREATE INDEX idx_notif_student_unread_date
    ON notifications (student_id, created_at DESC)
    WHERE is_read = FALSE AND deleted_at IS NULL;

-- 2. Rewrite the query
SELECT id, type, message, created_at
FROM notifications
WHERE student_id = 1042
  AND is_read    = FALSE
  AND deleted_at IS NULL
ORDER BY created_at DESC
LIMIT 50;           -- always paginate
```

**Likely computation cost after fix**

| Step | Before | After |
|------|--------|-------|
| Scan | Full table scan — O(5M) | Index scan — O(log 5M + K) where K ≈ 100 |
| Sort | O(K log K) on full result | Covered by index ordering — O(0) extra sort |
| Network | All columns, all rows | Selected columns, paginated |

The query goes from **seconds → milliseconds** with the partial index.

---

### Should You Index Every Column?

**No — this is bad advice.**

| Downside | Explanation |
|----------|-------------|
| **Write amplification** | Every `INSERT`/`UPDATE`/`DELETE` must update *every* index, not just the table |
| **Storage bloat** | Each index is a separate B-tree on disk |
| **Query planner confusion** | Too many indexes can cause the planner to pick a suboptimal one |
| **Maintenance overhead** | `VACUUM`, `ANALYZE`, and `REINDEX` take much longer |

Index selectively: index columns that appear in `WHERE`, `ORDER BY`, or `JOIN` conditions for your actual query patterns.

---

### Placement Notifications in the Last 7 Days

```sql
SELECT
    s.id        AS student_id,
    s.name,
    s.email,
    nt.message,
    n.created_at
FROM notifications n
JOIN notification_templates nt ON nt.id = n.template_id
JOIN students               s  ON s.id  = n.student_id
WHERE nt.type       = 'Placement'
  AND n.created_at >= NOW() - INTERVAL '7 days'
  AND n.deleted_at  IS NULL
ORDER BY n.created_at DESC;
```

*(If `notificationType` is directly on the `notifications` table as an enum column the join to `notification_templates` is removed and `notifications.notificationType = 'Placement'` is used directly.)*

---

## Stage 4

### Problem: DB Overwhelmed on Every Page Load

#### Suggested Solutions

---

#### 1. Response Caching (Redis)

Cache the result of `GET /notifications?studentId=X&page=1` in Redis with a short TTL (e.g., 30 seconds to 2 minutes).

```
Client → API → Redis hit? → Return cached response
                ↓ miss
               DB → store in Redis → return
```

**Tradeoffs**

| Pro | Con |
|-----|-----|
| Eliminates repeated identical DB queries | Staleness — student may not see a brand-new notification immediately |
| Sub-millisecond read latency from cache | Cache invalidation complexity on mark-read / new notification |
| Dramatically reduces DB connections | Extra infra (Redis cluster) |

**Invalidation strategy**: On `mark-read` or new notification insert, `DEL notifications:{studentId}:*` from cache.

---

#### 2. Unread Count Caching

The badge (unread count) is fetched on every page load. Cache it per student.

```
INCR unread_count:{studentId}   # when new notification arrives
DECR unread_count:{studentId}   # when marked read
GET  unread_count:{studentId}   # for badge display
```

**Tradeoffs**

| Pro | Con |
|-----|-----|
| O(1) badge reads, zero DB hits | Counter can drift on crash (re-seed from DB on miss) |
| Instant update on SSE events | Requires atomic increment/decrement discipline |

---

#### 3. Pagination + Cursor-Based Navigation

Never load all notifications at once. Use keyset pagination:

```sql
SELECT ... FROM notifications
WHERE student_id = $1
  AND created_at < $cursor          -- keyset, not OFFSET
ORDER BY created_at DESC
LIMIT 20;
```

**Tradeoffs**

| Pro | Con |
|-----|-----|
| Constant-time page queries regardless of page number | Cannot jump to arbitrary page number |
| No OFFSET drift when new rows insert | Slightly more complex client implementation |

---

#### 4. Read Replica for Reads

Route all `SELECT` queries to a read replica; writes go to primary.

**Tradeoffs**

| Pro | Con |
|-----|-----|
| Horizontal scaling of read throughput | Replication lag (~10–100 ms) means replica may not reflect very recent writes |
| Isolates read pressure from write workload | Additional infra and failover complexity |

---

#### 5. CDN / Edge Caching for Static Payloads

For notification lists that don't change per-student (e.g., a global "events today" list), push to a CDN edge node.

**Tradeoffs**

| Pro | Con |
|-----|-----|
| Global low-latency access | Not suitable for personalised per-student notifications |

---

## Stage 5

### Shortcomings of the Proposed Implementation

```python
function notify_all(student_ids: array, message: string):
    for student_id in student_ids:
        send_email(student_id, message)    # calls Email API
        save_to_db(student_id, message)    # DB insert
        push_to_app(student_id, message)   # SSE / WebSocket push
```

| Shortcoming | Impact |
|-------------|--------|
| **Synchronous loop** — 50,000 iterations on a single thread | At ~100ms per student = **83 minutes** to complete |
| **Tight coupling** — email, DB, push in same transaction | One failure (e.g., Email API timeout) stalls everything |
| **No error handling** — partial failure leaves students in inconsistent state | Some students get emails, some don't, no retry |
| **Blocking HTTP calls** to Email API inside loop | Network I/O blocks progress; one slow response halts the queue |
| **No idempotency** — re-running on failure resends already-sent emails | Duplicate notifications |
| **No observability** — no logging of which students succeeded/failed | Impossible to audit or recover |

---

### The Email Failure Scenario

> Logs indicate `send_email` failed for 200 students midway.

With the original design there is **no recovery** — you don't know which 200 failed, and re-running `notify_all` from the top resends to the 49,800 who already got it.

---

### Redesigned Implementation

**Architecture: Message Queue + Worker Pool + Dead-Letter Queue**

```
Admin clicks "Notify All"
         │
         ▼
  API enqueues one job per student into Redis Queue / RabbitMQ / SQS
         │
         ▼
  N worker processes consume jobs concurrently
    ├── save_to_db(student_id, message)   # idempotent upsert
    ├── send_email(student_id, message)   # with retry
    └── push_to_app(student_id, message)  # SSE fan-out
         │
   on permanent failure ──► Dead-Letter Queue (DLQ) for manual review
```

**Revised Pseudocode**

```python
# ── Admin endpoint ──────────────────────────────────────────────────────────
function notify_all(student_ids: array, message: string) -> job_id:
    job_id = generate_uuid()
    log.info("notify_all enqueuing", job_id=job_id, count=len(student_ids))

    for student_id in student_ids:
        enqueue(queue="notifications", payload={
            "job_id"     : job_id,
            "student_id" : student_id,
            "message"    : message,
            "enqueued_at": now()
        })

    log.info("notify_all enqueue complete", job_id=job_id)
    return job_id   # 202 Accepted — client polls job status

# ── Worker (runs on N parallel processes / containers) ──────────────────────
function process_notification_job(job):
    log.info("Processing job", job_id=job.job_id, student_id=job.student_id)

    try:
        # 1. Persist first — idempotent upsert (ON CONFLICT DO NOTHING)
        save_to_db(job.student_id, job.message, job.job_id)
        log.info("DB save OK", student_id=job.student_id)

        # 2. Send email with exponential-backoff retry
        retry(max_attempts=3, backoff="exponential"):
            send_email(job.student_id, job.message)
        log.info("Email sent", student_id=job.student_id)

        # 3. Real-time push (best-effort — not retried, SSE is ephemeral)
        push_to_app(job.student_id, job.message)
        log.info("Push delivered", student_id=job.student_id)

        ack(job)   # remove from queue

    except PermanentError as e:
        log.error("Permanent failure, sending to DLQ", student_id=job.student_id, error=e)
        move_to_dlq(job)

    except TransientError as e:
        log.warn("Transient failure, requeueing", student_id=job.student_id, attempt=job.attempt)
        requeue(job, delay=backoff(job.attempt))

# ── DLQ Replay (ops tooling) ────────────────────────────────────────────────
function replay_dlq():
    for job in dead_letter_queue:
        log.info("Replaying DLQ job", job_id=job.job_id, student_id=job.student_id)
        enqueue(queue="notifications", payload=job)
```

---

### Should DB Save and Email Happen Together?

**No — they should be decoupled.**

| Concern | Reasoning |
|---------|-----------|
| **Email is not transactional** | You cannot roll back an email once sent. If you wrap both in one transaction and the DB commit fails after the email sends, you have a "ghost" email with no DB record. |
| **Failure domains differ** | Email API is an external service with its own SLA. DB is internal. Coupling them means an Email API outage also prevents DB writes. |
| **Idempotency** | DB write should use `ON CONFLICT DO NOTHING` on `(job_id, student_id)` — this allows safe retries. Email retries are idempotent only if the email provider supports idempotency keys. |
| **Correct order** | Write to DB **first** so the student can see the notification in-app immediately. Email delivery is async and can follow. |

---

## Stage 6

### Priority Inbox — Approach

#### Priority Score Formula

```
priority_score = type_weight × e^(−λ × age_in_hours)
```

| Type | Weight |
|------|--------|
| Placement | 3 |
| Result | 2 |
| Event | 1 |

`λ = 0.05` — controls how quickly recency decays. At λ = 0.05, a notification halves in recency score after ~14 hours.

This satisfies the requirement:
- **Type weight** ensures Placements outrank Results/Events at the same age.
- **Recency decay** ensures a brand-new Event can beat a 5-day-old Placement.

---

#### Data Structure: Bounded Min-Heap

To maintain top-N notifications efficiently as new notifications arrive:

```
Heap invariant: min-heap of size N, root = lowest-priority item in top-N

On new notification arrives:
  score = compute_score(type, timestamp)
  if heap.size < N:
      heap.push(notification)                  # O(log N)
  elif score > heap.peek().score:
      heap.pop()                               # O(log N) — evict lowest
      heap.push(notification)                  # O(log N)
  else:
      discard (below top-N threshold)          # O(1)
```

**Complexity**

| Operation | Time |
|-----------|------|
| Initial build (M notifications) | O(M log N) |
| Each new notification | O(log N) |
| Extract top-N sorted | O(N log N) |
| Space | O(N) |

This is optimal — you never need to sort or scan the full notification list to maintain the top-N.

---

#### Implementation

See [`priority_inbox.js`](./priority_inbox.js) for the full working implementation.

Key components:
- `computeScore(type, timestamp)` — composite priority score
- `BoundedMinHeap` class — O(log N) bounded heap
- `streamIncomingNotifications(heap, newNotifications)` — live-update the top-N as new items arrive
- Output screenshots are in [`output_screenshots/`](./output_screenshots/)

---

#### How Top-N is Maintained Efficiently

The heap is kept alive in memory (or serialised to Redis as a sorted set). As the SSE/WebSocket layer delivers new notifications:

```
New notification event received
         │
         ▼
  compute_score(type, timestamp)
         │
         ▼
  heap.push(notification)   → O(log N)
         │
         ▼
  heap.toSortedArray()      → current top-N for display
```

For distributed deployments, replace the in-process heap with a **Redis Sorted Set** (`ZADD`, `ZREVRANGE`, `ZREMRANGEBYRANK`) — Redis handles concurrent writers atomically and the sorted set gives O(log M) for all operations where M = total size.
