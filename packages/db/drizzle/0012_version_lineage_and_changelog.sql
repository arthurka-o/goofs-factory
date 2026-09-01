ALTER TABLE `goof_definition_versions` ADD `parent_version` integer;--> statement-breakpoint
ALTER TABLE `goof_definition_versions` ADD `changelog` text;--> statement-breakpoint
ALTER TABLE `goof_definitions` ADD `scenarios` text;--> statement-breakpoint
ALTER TABLE `goof_definitions` ADD `forked_from` text;