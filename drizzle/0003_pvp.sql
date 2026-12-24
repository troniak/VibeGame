CREATE TABLE `pvp_rooms` (
  `id` text PRIMARY KEY NOT NULL,
  `version` integer NOT NULL DEFAULT 0,
  `data` text NOT NULL,
  `last_tick` integer NOT NULL,
  `updated` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pvp_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `token_hash` text NOT NULL,
  `name` text NOT NULL,
  `mode` text NOT NULL,
  `created` integer NOT NULL,
  `lobby` text NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pvp_sessions_token_idx` ON `pvp_sessions` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `pvp_rooms_updated_idx` ON `pvp_rooms` (`updated`);
