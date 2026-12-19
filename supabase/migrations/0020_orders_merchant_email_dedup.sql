-- =============================================================================
-- ZID Merchant Dashboard — merchant order-email dedup columns on `orders`
-- Migration: 0020_orders_merchant_email_dedup.sql
-- =============================================================================
-- Purpose:
--   When a new order is placed on a merchant's store, an automated "new order"
--   email is sent to the merchant's registered address (Gmail SMTP via
--   lib/emailService.ts). A checkout can be retried, a double-submit can race,
--   and a later dashboard sync can re-upsert the same order row — the email
--   must still go out EXACTLY ONCE.
--
--   `lib/merchantOrderEmail.ts` claims the send with an atomic conditional
--   PATCH:
--
--     PATCH /rest/v1/orders?order_number=eq.<n>&merchant_email_sent=eq.false
--     SET merchant_email_sent = true, merchant_email_sent_at = now()
--
--   Only the first writer gets a row back; the losers get `[]` and skip. These
--   columns are that claim's bookkeeping. The order write (`writeOrderToSupabase`)
--   stamps `merchant_email_sent: false` on insert; if this migration has not
--   been applied yet, `postgrestWrite` drops the unknown column and the
--   in-process dedup map still prevents same-process duplicates.
--
-- Design rules (same as the rest of the chain):
--   - Idempotent: ADD COLUMN IF NOT EXISTS. Safe to run repeatedly.
--   - Non-destructive: only ADD COLUMN; existing rows start with
--     merchant_email_sent = false (so the next write/retry may still email).
--   - Ends with NOTIFY pgrst so PostgREST re-introspects immediately.
-- =============================================================================

BEGIN;

ALTER TABLE IF EXISTS public.orders
  ADD COLUMN IF NOT EXISTS merchant_email_sent    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS merchant_email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS merchant_email_to      text;

-- Speeds up the claim lookup by order_number + sent flag.
CREATE INDEX IF NOT EXISTS orders_merchant_email_sent_idx
  ON public.orders (order_number, merchant_email_sent);

NOTIFY pgrst, 'reload schema';

COMMIT;
