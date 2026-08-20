CREATE TABLE `goof_usage_events` (
	`id` text PRIMARY KEY NOT NULL,
	`streamer_id` text NOT NULL,
	`goof_instance_id` text NOT NULL,
	`goof_definition_id` text NOT NULL,
	`kind` text NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`voice_alias` text,
	`characters` integer DEFAULT 0 NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `goof_usage_events_instance_idx` ON `goof_usage_events` (`goof_instance_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `goof_usage_events_streamer_idx` ON `goof_usage_events` (`streamer_id`,`created_at`);