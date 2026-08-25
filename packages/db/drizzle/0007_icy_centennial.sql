ALTER TABLE `goof_generation_attempts` ADD `cached_prompt_tokens` integer;--> statement-breakpoint
ALTER TABLE `goof_usage_events` ADD `cached_input_tokens` integer;