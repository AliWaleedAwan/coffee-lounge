-- 0045 The shop's month files (owner's request, Dec 2026): day-wise sale and purchase in Excel,
-- one sheet a month and one row a day, in a folder the owner chooses on the shop PC.
-- Each row written is kept here, so a click reads only the days that are not finished yet, and
-- a file that was lost or moved is filled again without working the month out anew.
INSERT INTO cl.system_settings (key, value) VALUES
  ('reports.sale_folder', '""'),
  ('reports.purchase_folder', '""');

CREATE TABLE cl.report_month_days (                             -- (M) a copy of what the files say
  file           text        NOT NULL CHECK (file ~ '^[a-z-]{3,40}$'),
  business_date  date        NOT NULL,
  amounts        jsonb       NOT NULL,
  is_final       boolean     NOT NULL,                          -- the day was over when written
  written_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (file, business_date)
);
GRANT UPDATE ON cl.report_month_days TO cl_app;
