# GD-074 — Coverage reliability: parse and freshness evidence

## First increment

The health endpoint previously self-initialized with HTTP status alone. An HTML error page or empty response with status 200 could appear healthy even though the actual reader could not parse stories. Cold health snapshots now use the same bounded source fan-out and parser as the news reader. The health cache identity is versioned so the old HTTP-only observations are not reused.

- `healthySources` measures successful fetch plus nonempty parsed sample; it does not establish publication permission or reader-visible items after admission.
- `freshSources` counts parsed samples containing a non-future publisher-supplied date within 72 hours at response time. This initial threshold is an operational diagnostic, not a quality judgment or SLA.
- Missing/invalid dates do not become fresh through retrieval timestamps; future-dated entries are counted separately. No new external requests, AI calls or recurring schedule.
- The existing coverage report now includes freshness and routing-region configured/healthy/fresh counts, and publisher counts in the bounded feed views. The global routing bucket is not the global reader view.
- Historical availability and reader-visible coverage require repeated measurements; a single success is not a 98% availability claim.

## Open recovery docket

AP: existing endpoint is an unverified third-party RSSHub dependency, with contract-required AP use. Do not bypass 403 or procure paid access. Dawn: investigate first-party endpoint and publisher terms; do not bypass 403. The East African: investigate current first-party feed and usage policy; the reported 404 warrants replacement research. All three remain unchanged pending evidence.

Africa is the first production-expansion priority. Research publishers from distinct African countries and languages; require first-party endpoint, rights review, provenance and technical sample before admission. Do not count the publisher directory as active reader coverage. The existing 300-item global acquisition cap and Cloudflare request/size budgets need review before increasing source count substantially.

Run `node tools/report-news-coverage.mjs` against production after deployment. Confirm source fingerprint, new freshness fields, coverage distribution and the three failing-source observations; record the snapshot without extrapolating uptime. Continue with rights-cleared candidates and Mission Control diagnostics separately.
