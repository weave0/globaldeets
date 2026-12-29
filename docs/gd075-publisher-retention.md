# GD-075 — Publisher-preserving bounded retention

## What changes

The reader already acquires at most 20 items per configured feed, and bounds source fan-out at module initialization. A second global recency cutoff of 300 items could erase a whole regional inventory even when its feeds were working. Retain the complete deduplicated bounded sample instead, with a versioned feed-cache identity. With the current 21 configured sources this permits at most 420 acquired items, not an unbounded archive.

The sample remains chronological before display selection. Existing regional filtering, diversity ranking, rights governance, origin evidence, translation limits, public page sizes, cache TTL and fetch fan-out remain unchanged. This is not a guarantee that every publisher supplies 20 usable or admissible stories, or that the first global page contains all publishers.

## Release checks

- Oversubscribed synthetic feeds with older African stories: all bounded samples remain available after admission, regional pagination and caching.
- Legacy truncated cache cannot satisfy the new identity.
- Existing fan-out, translation, source permission and cache tests remain in CI.
- After production deployment, run the coverage audit and compare configured/healthy/fresh publishers, retained totals and regional representation with GD-074. Do not infer added publishers or guaranteed uptime from synthetic tests.

## Next admission gates

No publisher is added in this release. Before increasing the actual fan-out, review Cloudflare invocation/subrequest budgets (including redirects and translation), response and KV sizes, and source-specific rights and endpoint evidence. A new source must not consume another region's existing inventory. Where a feed is failed or stale, do not manufacture current reporting or weaken publisher consent.
