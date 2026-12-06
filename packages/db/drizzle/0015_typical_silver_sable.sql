ALTER TABLE `generation_events` DROP COLUMN `round`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `model`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `role`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `input_tokens`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `output_tokens`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `cached_input_tokens`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `reasoning_tokens`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `latency_ms`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `retries`;--> statement-breakpoint
ALTER TABLE `generation_events` DROP COLUMN `files`;--> statement-breakpoint
ALTER TABLE `goof_instances` DROP COLUMN `anchor`;