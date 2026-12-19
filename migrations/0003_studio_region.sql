ALTER TABLE studios ADD COLUMN region TEXT;
UPDATE studios SET region = 'BE' WHERE branch_id IN (82, 91);
