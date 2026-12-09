# Security review: Phases 7–9 (2026-12-09)

Scope: API code added on `feat/phases-7-9`: Creative Studio, usage, prices, limits, analytics, audit viewer, agent image proposals, chat feedback and search, provider adapters, logging. An independent reviewer read the code against the house rules in `CLAUDE.md`. Web proxy behaviour, DB triggers, and the agents, documents and Admin AI modules were outside this pass; those were reviewed when they were built.

**Result:** no IDOR, tenant leak, SQL injection, SSRF or path traversal found. One real bug had already been found by tests: LIKE wildcards in search filters. It is fixed and listed below with the review findings.

## Fixed

| # | Finding | Fix |
|---|---|---|
| 1 | `%` and `_` in search inputs matched everything (Prisma passes LIKE wildcards) in chat search, the audit filter and the Admin AI user lookup | `escapeLike()` on every user-input `contains` / `startsWith`; tests for chat search and the audit filter |
| 2 | Provider error text reached users. On 401 it can include a masked part of the API key ("Incorrect API key provided: sk-proj-****abcd") | Auth failures return a fixed message with no provider text; other provider text is redacted and trimmed. Unit test with a realistic 401 body |
| 3 | Agent image proposal: the audit row was written outside the claim's transaction, and a failed start reset the proposal unconditionally | Claim and audit in one transaction. On failure, only an approved proposal with no job is reopened, audited as `chat.proposal_reopened` |
| 4 | The limit message showed organization, department and project usage figures to any user | Figures shown only for the person's own limit; shared limits say which limit and when it resets |
| 5 | Generated images had no size cap (uploads did), and image calls retried after a timeout or 5xx, which can bill twice | Upload caps apply (15 MB, 8192 px); image generation and edits no longer retry |
| 6 | Log redaction missed `token\":\"…` inside a JSON log line (escaped quotes) | Pattern handles escaped quotes; unit test |

## Open (accepted for now, with reason)

| # | Finding | Severity | Why accepted / plan |
|---|---|---|---|
| A | Limit checks are check-then-act: parallel requests can all pass and overshoot a limit slightly; the 2-active-jobs rule has the same race | Low–medium (spend control, not a data boundary) | Overshoot is bounded by how many requests a person can send at once. Fix with a per-user advisory lock around check and insert when limits become contractual |
| B | A cancelled image job records no image or cost, though the provider may still bill | Low | Usage shows estimates. Count cancelled-after-start jobs against IMAGES when exact billing matters |
| C | No per-user rate limit on image uploads, edits and reviews; uploads are held in memory (15 MB each) | Low | Reuse `RateLimiter` for these routes. Single trusted-staff deployment today |
| D | Conversation search scans the user's message text (no index) | Low | Bounded to the user's own conversations; add a trigram or full-text index if it slows |
| E | `modelId` is admin-entered and used in a provider URL path | Low (admin only) | Restrict the character set in the create-model schema |
| F | Two sends in the same chat at the same instant can both start (check-then-act) | Low | Harmless duplicate answer; a conditional insert would close it |
| G | A job cancelled just as it finishes can end as SUCCEEDED | Informational | Cosmetic |

## Checked and sound

- Creative routes: class-level `creative.use`; assets via project access (404 outside scope); jobs owner-only; edits limited to creator or project admin; versions stay within one organization and family.
- Storage keys are server-generated UUIDs (regex-checked); files are served with the sniffed image type only (no SVG or HTML), `nosniff`, sanitized download names.
- Provider base URLs come only from server settings; image URLs returned by providers are never fetched.
- Raw SQL is parameterized; the analytics `groupBy` maps an enum to fixed SQL fragments; dates are validated and bounded.
- Prices, limits, analytics and audit routes all carry permissions and organization scoping; limit targets are checked within the organization.
- Agent proposals re-read the prompt from the database, check permission before the claim, and run with the approver's own permissions, project access, limits and model role filter.
- Request logs hold no query strings, headers or bodies; incoming request ids are validated (no log injection).
