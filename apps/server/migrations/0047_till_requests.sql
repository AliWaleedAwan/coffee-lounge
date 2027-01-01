-- 0047 The cashier screen's order types, delivery locations and tips (owner's requests, Jan 2027).

-- 1. Service: a dine-in order taken at the till, at one of the shop's locations and without a
--    table. A table still always means dine-in; takeaway and delivery never have one.
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO STRICT c FROM pg_constraint
   WHERE conrelid = 'cl.dining_sessions'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%order_type = ''dine_in''%table_id IS NOT NULL%';
  EXECUTE format('ALTER TABLE cl.dining_sessions DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE cl.dining_sessions ADD CONSTRAINT session_table_is_dine_in
  CHECK (table_id IS NULL OR order_type = 'dine_in');

-- 2. Where the riders go. The owner edits the list in Settings.
INSERT INTO cl.system_settings (key, value) VALUES
  ('delivery.locations', '[
    "New Chirat Line", "Old Chirat Line", "Khatak Shop", "Gate No. 7", "JLTS Living", "Munir Line",
    "S&EOD Road", "RW", "JCO Colony Near Masjid", "JCO Colony CBR Road", "North Colony",
    "North Colony MOQ", "Munir Road New MOQ", "Munir Road", "Mehmood Road", "M. Hussain Road",
    "Shami Street", "Iqbal Road", "Sir Syed Road", "Sultan Colony", "Col Sher Khan Block",
    "Faculty Block", "Iqbal Block", "MCE Mess", "PAF Gate", "Qasim Line", "NUST Host",
    "Jinnah Host", "Sir Syed Host", "Gate No. 9", "Hilal Line", "BTB2", "BTB1", "Gate No. 3",
    "Mushtaq Street", "South Colony Near Masjid", "Liaqat Road", "Adnan Shaheed Apartment",
    "Saddat Block", "Khyber Hut", "Farhad Guest Room", "Nawazish Road", "Gate No. 4"]');

-- 3. Tips (this replaces D-28). A tip is the staff's money: it comes in with a payment and by the
--    same method, and is never part of the bill, of sales or of profit. A cash tip lies in the
--    drawer until it is paid out, so the shift expects it.
CREATE TABLE cl.tips (                                          -- (A)
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id bigint    NOT NULL UNIQUE REFERENCES cl.payments,
  amount     cl.amount NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER tips_append_only BEFORE UPDATE OR DELETE ON cl.tips
  FOR EACH ROW EXECUTE FUNCTION cl.forbid_update_delete();
GRANT SELECT, INSERT ON cl.tips TO cl_app;

ALTER TABLE cl.ledger_entries DROP CONSTRAINT ledger_entries_entry_type_check;
ALTER TABLE cl.ledger_entries ADD CONSTRAINT ledger_entries_entry_type_check
  CHECK (entry_type IN ('sale_receipt','tip','refund','purchase_payment','expense',
                        'cash_in','cash_out','adjustment','reversal'));

CREATE FUNCTION cl.ledger_on_tip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p cl.payments;
BEGIN
  SELECT * INTO STRICT p FROM cl.payments WHERE id = NEW.payment_id;
  PERFORM cl.ledger_post('tip', 'in', NEW.amount, cl.ledger_channel(p.method), p.transfer_provider,
    p.business_date, 'payment', p.id, 'tip:' || p.id, p.received_by);
  RETURN NULL;
END $$;
CREATE TRIGGER tips_ledger AFTER INSERT ON cl.tips
  FOR EACH ROW EXECUTE FUNCTION cl.ledger_on_tip();

-- A corrected payment method moves the payment's tip with it: it came by the same hand.
CREATE FUNCTION cl.ledger_on_tip_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tip cl.amount;
  previous bigint;
BEGIN
  SELECT amount INTO tip FROM cl.tips WHERE payment_id = NEW.payment_id;
  IF tip IS NULL THEN RETURN NULL; END IF;
  SELECT e.id INTO previous FROM cl.ledger_entries e
   WHERE e.source_key = COALESCE(
           (SELECT 'refund:' || max(r.id) || ':tip' FROM cl.refunds r
             WHERE r.payment_id = NEW.payment_id AND r.kind = 'method_correction' AND r.id < NEW.id),
           'tip:' || NEW.payment_id);
  PERFORM cl.ledger_post('reversal', 'out', tip, cl.ledger_channel(NEW.previous_method), NEW.previous_provider,
    NEW.business_date, 'refund', NEW.id, 'refund:' || NEW.id || ':tip-reversal', NEW.requested_by, previous);
  PERFORM cl.ledger_post('tip', 'in', tip, cl.ledger_channel(NEW.method), NEW.transfer_provider,
    NEW.business_date, 'refund', NEW.id, 'refund:' || NEW.id || ':tip', NEW.requested_by);
  RETURN NULL;
END $$;
CREATE TRIGGER refunds_tip_ledger AFTER INSERT ON cl.refunds
  FOR EACH ROW WHEN (NEW.kind = 'method_correction') EXECUTE FUNCTION cl.ledger_on_tip_correction();

-- The cash shift: as in 0024, and the tips of the shift. Cash tips raise the expected cash; card
-- and transfer totals stay the bills' money, with their tips beside them.
CREATE OR REPLACE VIEW cl.cash_shift_figures AS
SELECT s.id AS shift_id,
       s.opening_float,
       (coalesce(c.cash_sales, 0) + coalesce(r.to_cash, 0) - coalesce(r.from_cash, 0))::numeric(14,2) AS cash_sales,
       coalesce(c.cash_payments, 0)::int          AS cash_payments,
       coalesce(r.cash_refunds, 0)::numeric(14,2) AS cash_refunds,
       coalesce(m.paid_in, 0)::numeric(14,2)     AS paid_in,
       coalesce(m.paid_out, 0)::numeric(14,2)    AS paid_out,
       (s.opening_float + coalesce(c.cash_sales, 0) + coalesce(r.to_cash, 0) - coalesce(r.from_cash, 0)
          + coalesce(c.cash_tips, 0) + coalesce(r.tips_to_cash, 0) - coalesce(r.tips_from_cash, 0)
          - coalesce(r.cash_refunds, 0) + coalesce(m.paid_in, 0) - coalesce(m.paid_out, 0))::numeric(14,2)
                                                  AS expected_cash,
       (coalesce(o.card, 0) + coalesce(w.card, 0))::numeric(14,2)           AS card,
       (coalesce(o.jazzcash, 0) + coalesce(w.jazzcash, 0))::numeric(14,2)   AS jazzcash,
       (coalesce(o.easypaisa, 0) + coalesce(w.easypaisa, 0))::numeric(14,2) AS easypaisa,
       (coalesce(o.bank, 0) + coalesce(w.bank, 0))::numeric(14,2)           AS bank,
       (coalesce(c.cash_tips, 0) + coalesce(r.tips_to_cash, 0) - coalesce(r.tips_from_cash, 0))::numeric(14,2)
                                                  AS cash_tips,
       (coalesce(o.tips, 0) + coalesce(w.tips, 0))::numeric(14,2)           AS other_tips
  FROM cl.cash_shifts s
  LEFT JOIN LATERAL (SELECT sum(p.amount) AS cash_sales, count(*) AS cash_payments, sum(t.amount) AS cash_tips
                       FROM cl.payments p LEFT JOIN cl.tips t ON t.payment_id = p.id
                      WHERE p.cash_shift_id = s.id) c ON true
  LEFT JOIN LATERAL (SELECT sum(x.amount) FILTER (WHERE x.kind = 'refund' AND x.method = 'cash') AS cash_refunds,
                            sum(x.amount) FILTER (WHERE x.kind = 'method_correction' AND x.method = 'cash') AS to_cash,
                            sum(x.amount) FILTER (WHERE x.kind = 'method_correction' AND x.previous_method = 'cash') AS from_cash,
                            sum(t.amount) FILTER (WHERE x.kind = 'method_correction' AND x.method = 'cash') AS tips_to_cash,
                            sum(t.amount) FILTER (WHERE x.kind = 'method_correction' AND x.previous_method = 'cash') AS tips_from_cash
                       FROM cl.refunds x LEFT JOIN cl.tips t ON t.payment_id = x.payment_id
                      WHERE x.cash_shift_id = s.id) r ON true
  LEFT JOIN LATERAL (SELECT sum(x.amount) FILTER (WHERE x.kind = 'paid_in') AS paid_in,
                            sum(x.amount) FILTER (WHERE x.kind = 'paid_out') AS paid_out
                       FROM cl.cash_movements x WHERE x.shift_id = s.id) m ON true
  LEFT JOIN LATERAL (SELECT sum(p.amount) FILTER (WHERE p.method = 'card_manual') AS card,
                            sum(p.amount) FILTER (WHERE p.transfer_provider = 'jazzcash') AS jazzcash,
                            sum(p.amount) FILTER (WHERE p.transfer_provider = 'easypaisa') AS easypaisa,
                            sum(p.amount) FILTER (WHERE p.transfer_provider = 'bank') AS bank,
                            sum(t.amount) AS tips
                       FROM cl.payments p LEFT JOIN cl.tips t ON t.payment_id = p.id
                      WHERE p.method <> 'cash' AND p.created_at >= s.opened_at
                        AND (s.closed_at IS NULL OR p.created_at < s.closed_at)) o ON true
  -- Card and transfers refunded or corrected while the shift was open, signed.
  LEFT JOIN LATERAL (SELECT sum(y.signed) FILTER (WHERE y.method = 'card_manual') AS card,
                            sum(y.signed) FILTER (WHERE y.provider = 'jazzcash') AS jazzcash,
                            sum(y.signed) FILTER (WHERE y.provider = 'easypaisa') AS easypaisa,
                            sum(y.signed) FILTER (WHERE y.provider = 'bank') AS bank,
                            sum(y.tip) AS tips
                       FROM cl.refunds x
                       LEFT JOIN cl.tips t ON t.payment_id = x.payment_id AND x.kind = 'method_correction'
                       CROSS JOIN LATERAL (VALUES
                         (x.method, x.transfer_provider,
                          CASE x.kind WHEN 'refund' THEN -x.amount ELSE x.amount END, t.amount),
                         (x.previous_method, x.previous_provider, -x.amount, -t.amount))
                         AS y(method, provider, signed, tip)
                      WHERE y.method IS NOT NULL AND y.method <> 'cash'
                        AND x.created_at >= s.opened_at
                        AND (s.closed_at IS NULL OR x.created_at < s.closed_at)) w ON true;
