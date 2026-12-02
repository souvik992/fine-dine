CREATE TABLE menu_item_channel_off_v2 (
  item_id TEXT NOT NULL REFERENCES menu_item(id),
  channel TEXT NOT NULL CHECK (channel IN ('pos', 'website', 'app', 'swiggy', 'zomato', 'ownly')),
  off_at TEXT NOT NULL,
  off_by TEXT,
  PRIMARY KEY (item_id, channel)
) WITHOUT ROWID;

INSERT INTO menu_item_channel_off_v2 (item_id, channel, off_at, off_by)
SELECT item_id, channel, off_at, off_by FROM menu_item_channel_off;
DROP TABLE menu_item_channel_off;
ALTER TABLE menu_item_channel_off_v2 RENAME TO menu_item_channel_off;
