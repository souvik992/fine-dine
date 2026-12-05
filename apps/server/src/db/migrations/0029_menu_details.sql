-- Menu details for Swiggy, Zomato and the website (2026-12-05): a dish's description and egg as its own food type
-- (egg dishes keep veg = 0; Swiggy has no egg type and shows them as non-veg), and a description on add-on options.
ALTER TABLE menu_item ADD COLUMN description TEXT;
ALTER TABLE menu_item ADD COLUMN egg INTEGER NOT NULL DEFAULT 0;
ALTER TABLE addon ADD COLUMN description TEXT;
