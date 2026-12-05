# ADR 0001: Incident Readiness, Emergency Kill-Switch, and Backup Strategy

- **Status**: Accepted
- **Date**: 2026-12-05
- **Context**: Following industry incidents (e.g., third-party/supply-chain cyberattacks forcing full-platform shutdowns), TalentHub requires built-in resilience to isolate compromised tenants, halt mutations without redeploying Workers, recover data from a clean state, and protect user credits when external AI/messaging providers fail.

## Decision

1. **D1-Backed Emergency Kill-Switch & Maintenance Mode (Global & Per-Tenant)**
   - Store operational flags (`maintenance_mode`, `read_only_mode`) at both global and `organization_id` levels in Cloudflare D1.
   - Provide Superadmin Console controls to toggle these modes and to **Revoke All Sessions** (global or per-tenant) by purging matching rows in the `session` table.
   - *Trade-off*: Adds a lightweight D1 read/cache check on authenticated/mutating requests, chosen over environment-variable/redeploy-based toggles for instant response time.

2. **Scheduled D1 Backup & R2 Versioning**
   - Run a daily Cloudflare Cron Trigger to export `talenthub-db` (D1) to a dedicated, isolated R2 backup bucket with a **30-day retention** lifecycle.
   - Enable object versioning on `talenthub-cvs` (R2).
   - *Trade-off*: Minor R2 storage cost in exchange for clean-state recovery independent of D1's built-in 30-day Time Travel.

3. **Third-Party Adapter Circuit Breaker & Credit Protection**
   - Enforce strict timeouts, circuit breakers, and scheduled API key rotation on all external adapters (LLM CV screening, WhatsApp gateway).
   - When the CV queue circuit breaker trips, automatically execute `refundCredit` and mark the applicant status as retryable rather than silently consuming credits.
