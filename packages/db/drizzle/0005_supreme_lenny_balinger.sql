ALTER TABLE `goof_generation_attempts` ADD `run_id` text NOT NULL;--> statement-breakpoint
ALTER TABLE `goof_generation_attempts` ADD `description` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX `goof_generation_attempts_run_idx` ON `goof_generation_attempts` (`run_id`,`round`);