CREATE TABLE `vibe_rooms` (
  `code` text PRIMARY KEY NOT NULL,
  `version` integer NOT NULL DEFAULT 0,
  `data` text NOT NULL,
  `updated` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vibe_players` (
  `id` text PRIMARY KEY NOT NULL,
  `token_hash` text NOT NULL,
  `room` text NOT NULL,
  `name` text NOT NULL,
  `state` text NOT NULL,
  `seen` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vibe_players_token_idx` ON `vibe_players` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `vibe_players_room_idx` ON `vibe_players` (`room`,`seen`);
