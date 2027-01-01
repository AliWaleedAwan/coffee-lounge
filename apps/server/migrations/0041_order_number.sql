-- 0041 Short order numbers (owner's request, Dec 2026): day, month and the day's order, as on the
-- old till: 12120023 is the 23rd order of 12 December. The same number comes back next year, so
-- a number is unique within its business date, not for ever.
ALTER TABLE cl.dining_sessions DROP CONSTRAINT dining_sessions_session_no_key;
CREATE UNIQUE INDEX dining_sessions_no_per_day ON cl.dining_sessions (business_date, session_no);
