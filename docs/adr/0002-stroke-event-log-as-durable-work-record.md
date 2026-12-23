# Append-only stroke event log is the durable record of Work

We now keep a **Student**'s reasoning permanently. The chat-era transcript cache was short-lived and deleted when the **Session** completed. The durable record of **Work** is an append-only, per-Session event log (`stroke_added`, `stroke_erased`, …) with a sequence number per Session. It is stored in compact encoding: simplified strokes, quantised integer coordinates, delta-encoded points, and times relative to the start of each stroke, all behind a single tested encoder/decoder module. Each **Check** records *(session, sequence number, renderer version)*, so the exact snapshot the **Tutor** judged can be rebuilt on demand. We chose a log over saving canvas state at each Check because timing, ordering and erasures are themselves evidence of reasoning, and they cannot be recovered later. The log also makes teacher replay possible later at no extra cost.

## Considered Options

- **Store every Check snapshot image permanently:** about 50–150 KB per Check, growing without bound. Rejected; images are kept only for about 30 days, to debug misreads, then deleted by a scheduled job.
- **Canvas state saved only at each Check:** smaller and simpler, but it loses hesitation, order and erasures.
- **Logs in Supabase Storage from the start (one object per batch):** cheapest per GB, but it produces many tiny objects, slow reads at Check time, and no transactions with the Check record.
- **Two tiers from day one (database while active, compacted to Storage on completion):** this is where we expect to end up, but we are deferring it. We start with database rows only, one per client batch. Because Check records reference sequence numbers and never row ids, compaction can be added later without migrating references.

## Consequences

- **Client writes and Checks.** The client batches events (about every 5 s, about every 50 events, and when the page is hidden) and buffers unsent events in IndexedDB so a dropped connection can't lose Work. A Check flushes first, then asks the server to judge up to sequence N.
- **Retention is a policy, not a constant.** NY Education Law § 2-d / 8 NYCRR Part 121 sets no fixed retention period. Each district's contract decides it, including return, transfer or destruction at contract end (§121.6(a)(7)). The default policy keeps full logs for the school year, then reduces each Session to its canvas state at each Check plus the final Work. Per-district policies will hang off a District/School entity that does not exist yet; adding it is a separate piece of modeling.
- **Every store must be findable by Student,** so a Student's or district's data can be exported and verifiably deleted. This covers database rows, any future compacted Storage objects, and short-lived snapshots. The export and delete tools themselves are deferred until a contract needs them.
- **No secondary use.** Logs, Checks and **Misconceptions** are used only to tutor that Student (and later to inform their teacher), never for model training or product analytics, unless a contract explicitly authorizes it (§121.9(a)(4), (a)(8)).
- **Misconceptions can be challenged.** Parents can challenge the accuracy of student data (§ 2-d(3)(c)(4)), so every Misconception links back to the Check that produced it as evidence.
