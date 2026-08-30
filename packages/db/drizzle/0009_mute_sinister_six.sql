CREATE TABLE `assets` (
	`id` text PRIMARY KEY NOT NULL,
	`streamer_id` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`ext` text NOT NULL,
	`mime_type` text NOT NULL,
	`bytes` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`streamer_id`) REFERENCES `streamers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `assets_streamer_kind_idx` ON `assets` (`streamer_id`,`kind`);