-- Waitlist: when a guest who phoned ahead will arrive, and the table they wait for (shown on the floor).
-- table_id stays the table they were seated at; wanted_table_id is the one they wait for.
ALTER TABLE waitlist_entry ADD COLUMN expected_at TEXT;
ALTER TABLE waitlist_entry ADD COLUMN wanted_table_id TEXT REFERENCES dining_table(id);
CREATE INDEX idx_waitlist_wanted_table ON waitlist_entry (wanted_table_id) WHERE status = 'waiting';
