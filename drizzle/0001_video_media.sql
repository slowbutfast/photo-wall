ALTER TABLE `photos` ADD `media_type` text DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `poster_path` text;--> statement-breakpoint
ALTER TABLE `photos` ADD `video_provider` text;--> statement-breakpoint
ALTER TABLE `photos` ADD `video_provider_id` text;--> statement-breakpoint
ALTER TABLE `photos` ADD `video_status` text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `video_resolutions` text;--> statement-breakpoint
ALTER TABLE `photos` ADD `duration_sec` real;
