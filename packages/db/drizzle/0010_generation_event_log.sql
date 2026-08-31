CREATE TABLE `generation_events` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`round` integer,
	`model` text,
	`role` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cached_input_tokens` integer,
	`reasoning_tokens` integer,
	`latency_ms` integer,
	`retries` integer DEFAULT 0 NOT NULL,
	`payload` text,
	`files` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `generation_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `generation_events_run_idx` ON `generation_events` (`run_id`,`seq`);--> statement-breakpoint
CREATE INDEX `generation_events_kind_idx` ON `generation_events` (`kind`,`created_at`);--> statement-breakpoint
CREATE TABLE `generation_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`streamer_id` text NOT NULL,
	`description` text NOT NULL,
	`origin` text DEFAULT 'web' NOT NULL,
	`outcome` text,
	`definition_id` text,
	`overridden` integer DEFAULT false NOT NULL,
	`basis` text,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`definition_id`) REFERENCES `goof_definitions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `generation_runs_streamer_idx` ON `generation_runs` (`streamer_id`,`started_at`);--> statement-breakpoint
DROP TABLE `goof_generation_attempts`;--> statement-breakpoint
ALTER TABLE `goof_usage_events` ADD `run_id` text;--> statement-breakpoint
CREATE INDEX `goof_usage_events_run_idx` ON `goof_usage_events` (`run_id`);