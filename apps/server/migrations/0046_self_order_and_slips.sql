-- 0046 Self ordering, two slips for every order, order numbers without a date (owner's
-- request, Jan 2027).
--
-- 1. Order numbers are one running count that never starts again and has no date in it. A
--    sequence gives them: no two orders can get the same number, and no order waits for another
--    (a number can be missing when an order is refused). It starts above the old till's last
--    slips (8054680 on 28 December 2026); the owner sets the exact number in Settings.
CREATE SEQUENCE cl.order_numbers AS bigint START WITH 8060001;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE cl.order_numbers TO cl_app;

INSERT INTO cl.system_settings (key, value) VALUES
  ('orders.next_number', '8060001'),
  -- 2. Guests' orders go straight to the kitchen (this replaces DEC-04). true asks staff first.
  ('orders.guest_approval', 'false'),
  -- 3. The order slips are drawn like the old till's; 'text' uses the printer's own letters.
  ('printing.slip_style', '"picture"');

-- An order nobody had to accept has nobody who accepted it: only for guests' own orders.
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO STRICT c FROM pg_constraint
   WHERE conrelid = 'cl.order_rounds'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%decided_by IS NOT NULL%';
  EXECUTE format('ALTER TABLE cl.order_rounds DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE cl.order_rounds ADD CONSTRAINT order_rounds_decision_known CHECK (
  status NOT IN ('accepted','rejected')
  OR (decided_at IS NOT NULL AND (decided_by IS NOT NULL OR (status = 'accepted' AND source = 'qr')))
);

-- 4. The shop's own order screen: where its orders come in, like a QR code nobody scans.
ALTER TABLE cl.qr_entry_points DROP CONSTRAINT qr_entry_points_kind_check;
ALTER TABLE cl.qr_entry_points ADD CONSTRAINT qr_entry_points_kind_check
  CHECK (kind IN ('table','counter_takeaway','self_order'));

-- 5. The customer's slip of an order (document_id = the round).
ALTER TABLE cl.print_jobs DROP CONSTRAINT print_jobs_document_type_check;
ALTER TABLE cl.print_jobs ADD CONSTRAINT print_jobs_document_type_check
  CHECK (document_type IN ('kitchen_ticket','order_slip','receipt','refund_slip','shift_report','test_page','day_end'));
