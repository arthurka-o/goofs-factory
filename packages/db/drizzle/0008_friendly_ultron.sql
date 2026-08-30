CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`streamer_id` text NOT NULL,
	`user_agent` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`streamer_id`) REFERENCES `streamers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_streamer_idx` ON `sessions` (`streamer_id`);--> statement-breakpoint
ALTER TABLE `streamers` ADD `twitch_display_name` text;--> statement-breakpoint
ALTER TABLE `streamers` ADD `twitch_profile_image_url` text;--> statement-breakpoint
CREATE UNIQUE INDEX `streamers_twitch_user_id_idx` ON `streamers` (`twitch_user_id`);