CREATE TABLE `cameras` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`camera_id` text NOT NULL,
	`last_seen_at` integer NOT NULL
);
