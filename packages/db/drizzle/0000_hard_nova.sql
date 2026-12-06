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
CREATE INDEX `assets_streamer_kind_idx` ON `assets` (`streamer_id`,`kind`);--> statement-breakpoint
CREATE TABLE `generation_events` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`payload` text,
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
	`redacted_at` text,
	FOREIGN KEY (`definition_id`) REFERENCES `goof_definitions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `generation_runs_streamer_idx` ON `generation_runs` (`streamer_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `goof_definition_versions` (
	`definition_id` text NOT NULL,
	`version` integer NOT NULL,
	`files` text NOT NULL,
	`bundle_hash` text NOT NULL,
	`controls_manifest` text DEFAULT '[]' NOT NULL,
	`capabilities` text DEFAULT '[]' NOT NULL,
	`spec` text,
	`parent_version` integer,
	`changelog` text,
	`sdk_version` text NOT NULL,
	`compiled_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`definition_id`, `version`),
	FOREIGN KEY (`definition_id`) REFERENCES `goof_definitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `goof_definition_versions_hash_idx` ON `goof_definition_versions` (`bundle_hash`);--> statement-breakpoint
CREATE TABLE `goof_definitions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`kind` text DEFAULT 'static' NOT NULL,
	`origin` text DEFAULT 'generated' NOT NULL,
	`author_streamer_id` text,
	`visibility` text DEFAULT 'private' NOT NULL,
	`platforms` text DEFAULT '["twitch"]' NOT NULL,
	`scenarios` text,
	`forked_from` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`author_streamer_id`) REFERENCES `streamers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `goof_instances` (
	`id` text PRIMARY KEY NOT NULL,
	`streamer_id` text NOT NULL,
	`goof_definition_id` text NOT NULL,
	`pinned_version` integer NOT NULL,
	`running` integer DEFAULT false NOT NULL,
	`panel_mode` text DEFAULT 'live' NOT NULL,
	`chat_mode` text DEFAULT 'live' NOT NULL,
	`control_values` text DEFAULT '{}' NOT NULL,
	`theme_overrides` text DEFAULT '{}' NOT NULL,
	`voice_bindings` text DEFAULT '{}' NOT NULL,
	`overlay_token` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`streamer_id`) REFERENCES `streamers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`goof_definition_id`) REFERENCES `goof_definitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `goof_instances_streamer_idx` ON `goof_instances` (`streamer_id`);--> statement-breakpoint
CREATE TABLE `goof_state_snapshots` (
	`goof_instance_id` text PRIMARY KEY NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`data` text,
	`controls` text DEFAULT '[]' NOT NULL,
	`pool` text DEFAULT '{}' NOT NULL,
	FOREIGN KEY (`goof_instance_id`) REFERENCES `goof_instances`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `goof_usage_events` (
	`id` text PRIMARY KEY NOT NULL,
	`streamer_id` text NOT NULL,
	`goof_instance_id` text,
	`goof_definition_id` text,
	`run_id` text,
	`kind` text NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`voice_alias` text,
	`characters` integer DEFAULT 0 NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cached_input_tokens` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `goof_usage_events_instance_idx` ON `goof_usage_events` (`goof_instance_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `goof_usage_events_streamer_idx` ON `goof_usage_events` (`streamer_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `goof_usage_events_run_idx` ON `goof_usage_events` (`run_id`);--> statement-breakpoint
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
CREATE TABLE `streamers` (
	`id` text PRIMARY KEY NOT NULL,
	`twitch_user_id` text,
	`twitch_login` text,
	`twitch_display_name` text,
	`twitch_profile_image_url` text,
	`twitch_access_token_enc` text,
	`twitch_refresh_token_enc` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `streamers_twitch_user_id_idx` ON `streamers` (`twitch_user_id`);