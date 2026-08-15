CREATE TABLE `goof_definition_versions` (
	`definition_id` text NOT NULL,
	`version` integer NOT NULL,
	`files` text NOT NULL,
	`bundle_hash` text NOT NULL,
	`controls_manifest` text DEFAULT '[]' NOT NULL,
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
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`author_streamer_id`) REFERENCES `streamers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `goof_generation_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`definition_id` text,
	`round` integer NOT NULL,
	`files` text,
	`errors` text,
	`model` text,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`succeeded` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`definition_id`) REFERENCES `goof_definitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `goof_generation_attempts_definition_idx` ON `goof_generation_attempts` (`definition_id`);--> statement-breakpoint
CREATE TABLE `goof_instances` (
	`id` text PRIMARY KEY NOT NULL,
	`streamer_id` text NOT NULL,
	`goof_definition_id` text NOT NULL,
	`pinned_version` integer NOT NULL,
	`running` integer DEFAULT false NOT NULL,
	`control_values` text DEFAULT '{}' NOT NULL,
	`theme_overrides` text DEFAULT '{}' NOT NULL,
	`anchor` text DEFAULT 'bottom-center' NOT NULL,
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
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`data` text,
	`controls` text DEFAULT '[]' NOT NULL,
	`pool` text DEFAULT '{}' NOT NULL,
	FOREIGN KEY (`goof_instance_id`) REFERENCES `goof_instances`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `streamers` (
	`id` text PRIMARY KEY NOT NULL,
	`twitch_user_id` text,
	`twitch_login` text,
	`twitch_access_token_enc` text,
	`twitch_refresh_token_enc` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
