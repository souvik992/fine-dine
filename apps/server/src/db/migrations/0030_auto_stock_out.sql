-- 0030_auto_stock_out.sql — Dishes off because stock ran out (product owner, 2026-12-06). New table only.
-- With config `stock.autoSoldOut` on, a dish whose recipe uses a material at zero or below has a row here and is off on
-- every channel (as menu_item.available = 0, but kept apart from the sold-out switch people use). The server keeps the
-- rows in step with stock inside each command; a row goes when stock is added (the history is in audit_event).
CREATE TABLE menu_item_stock_out (
  item_id        TEXT NOT NULL PRIMARY KEY REFERENCES menu_item(id),
  stock_item_ids TEXT NOT NULL, -- JSON array of the materials at zero or below
  since          TEXT NOT NULL
) WITHOUT ROWID;
