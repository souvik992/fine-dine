-- 0028_loyalty.sql — Loyalty points (product owner 2026-12-05). New table only.
-- loyalty_points: per bill, the points it earned (when settled) and the points it redeemed (when printed; printing the
-- bill again replaces them). The guest is the mobile's digits (shared customers.ts phoneDigits). A guest's balance is
-- earned minus redeemed over bills that are not void, so a voided bill gives redeemed points back and takes earned
-- points away without changing any row. value_paise: the discount the points gave (redeem) or the amount paid they
-- were earned on (earn), as at the time.
CREATE TABLE loyalty_points (
  bill_id     TEXT NOT NULL REFERENCES bill(id),
  kind        TEXT NOT NULL CHECK (kind IN ('earn', 'redeem')),
  phone       TEXT NOT NULL,
  points      INTEGER NOT NULL CHECK (points > 0),
  value_paise INTEGER NOT NULL CHECK (value_paise >= 0),
  at          TEXT NOT NULL,
  PRIMARY KEY (bill_id, kind)
);
CREATE INDEX loyalty_points_phone ON loyalty_points (phone);
