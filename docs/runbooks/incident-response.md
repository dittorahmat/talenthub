# Incident Response & Resilience Runbook

This runbook documents the operational procedures for handling security incidents, third-party outages, data recovery, and client communication on **TalentHub**.

---

## 1. Emergency Kill-Switch Procedures

### A. Session Revocation (`POST /api/superadmin/sessions/revoke`)
Use when a user account, tenant, or platform-wide session compromise is suspected.
- **Per-Tenant**: Open **Superadmin Console** (`#/superadmin`) → *Kontrol Keamanan & Darurat (Session Kill-Switch)* → select the target organization → click **Cabut Sesi Tenant Terpilih**.
- **Global**: Open **Superadmin Console** → click **Cabut Semua Sesi Global**.
- Both actions immediately purge matching rows from the `session` table in Cloudflare D1 and record an `[AUDIT] SUPERADMIN_SESSION_REVOKE` log.

### B. Maintenance / Read-Only Mode (`POST /api/superadmin/maintenance`)
Use to halt all mutating operations (`POST`, `PUT`, `PATCH`, `DELETE`) without redeploying the Worker.
- **Per-Tenant**: In **Superadmin Console** → *Maintenance / Read-Only Mode*, select the organization, enter a reason, and toggle **Aktifkan Maintenance Tenant**.
- **Global**: Toggle **Aktifkan Maintenance Global** in **Superadmin Console**.
- All mutating API requests return `HTTP 503` while `GET` requests, `/api/auth/*`, and `/api/superadmin/*` remain accessible.

---

## 2. Backup & Restore (D1 & R2)

- **Automated Daily D1 Backup**: Cloudflare Cron Trigger (`0 2 * * *`) exports core D1 tables (`organizations`, `user`, `jobs`, `applicants`, `inbox_items`, `credit_wallets`, `credit_transactions`, `maintenance_flags`, `circuit_breaker_states`) to the isolated `BACKUP_STORAGE` R2 bucket (`talenthub-backups`) under `backups/YYYY-MM-DD/d1-backup.json` with **30-day retention**.
- **R2 Object Versioning**: Enabled on `talenthub-cvs` to recover accidentally deleted or overwritten CV files.
- **Restore Procedure**:
  1. Enable **Global Maintenance Mode** via Superadmin Console.
  2. Download the target clean snapshot from `talenthub-backups/backups/YYYY-MM-DD/d1-backup.json`.
  3. Restore via `wrangler d1 execute talenthub-db --remote --file=...` or D1 Time Travel (`wrangler d1 time-travel restore`).
  4. Verify integrity and disable Maintenance Mode.

---

## 3. Third-Party Outages & API Key Rotation

### A. Circuit Breaker & Auto-Refund
- External adapters (Gemini/OpenAI LLM & WhatsApp gateway) enforce strict timeouts and D1-persisted `CircuitBreaker` state (`circuit_breaker_states`).
- When the CV screening circuit breaker trips (`CircuitOpenError`), the queue consumer automatically calls `refundCredit` and marks the `inbox_items` row as `retryable`.

### B. API Key Rotation Schedule
- Rotate `GEMINI_API_KEY`, `OPENAI_API_KEY`, `WHATSAPP_API_KEY`, and `BETTER_AUTH_SECRET` **every 90 days** (or immediately upon suspected exposure):
  ```bash
  wrangler secret put GEMINI_API_KEY
  wrangler secret put OPENAI_API_KEY
  wrangler secret put BETTER_AUTH_SECRET
  ```

---

## 4. Client Incident Communication Template

> **Subject:** [TalentHub Status] Pemberitahuan Pemeliharaan / Pemulihan Layanan
>
> Halo Tim [Nama Perusahaan],
>
> Pada [Tanggal & Waktu WIB], kami mendeteksi [gangguan pada layanan pihak ketiga / aktivitas tidak biasa] dan segera mengaktifkan mode proteksi (*Read-Only Mode*) untuk menjaga keamanan data Anda.
>
> **Status Saat Ini:** [Dalam Penanganan / Sudah Pulih]
> **Dampak:** [Penjelasan singkat, misal: proses screening CV otomatis tertunda sementara; kredit yang belum terproses telah dikembalikan otomatis].
> **Tindakan yang Perlu Dilakukan:** [Tidak ada / Silakan login ulang jika sesi Anda dicabut demi keamanan].
>
> Terima kasih atas pengertiannya.
> Tim TalentHub
