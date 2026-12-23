CREATE TABLE vibe_profiles (
 id TEXT PRIMARY KEY,
 username TEXT NOT NULL,
 created INTEGER NOT NULL,
 last_seen INTEGER NOT NULL,
 online_ms INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE vibe_profile_keys (token_hash TEXT PRIMARY KEY, profile_id TEXT NOT NULL, created INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX vibe_profile_keys_owner ON vibe_profile_keys(profile_id);
--> statement-breakpoint
CREATE TABLE vibe_profile_tickets (token_hash TEXT PRIMARY KEY, profile_id TEXT NOT NULL, game TEXT NOT NULL, expires INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE vibe_profile_results (
 profile_id TEXT NOT NULL,
 game TEXT NOT NULL,
 match_id TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('win','loss','draw')),
 kills INTEGER NOT NULL DEFAULT 0,
 ended INTEGER NOT NULL,
 PRIMARY KEY(profile_id,game,match_id)
);
--> statement-breakpoint
CREATE INDEX vibe_profile_results_time ON vibe_profile_results(profile_id,ended,game,match_id);
