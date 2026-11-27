CREATE TABLE IF NOT EXISTS profiles (
 id TEXT PRIMARY KEY, principal TEXT UNIQUE NOT NULL, name TEXT NOT NULL, seen INTEGER NOT NULL,
 preferences TEXT NOT NULL DEFAULT '{}', wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0,
 draws INTEGER NOT NULL DEFAULT 0, streak INTEGER NOT NULL DEFAULT 0, best INTEGER NOT NULL DEFAULT 0, xp INTEGER NOT NULL DEFAULT 0,
 window INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS standings (
 season TEXT NOT NULL, player TEXT NOT NULL REFERENCES profiles(id), rating INTEGER NOT NULL,
 wins INTEGER NOT NULL, losses INTEGER NOT NULL, draws INTEGER NOT NULL, PRIMARY KEY(season,player)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS standings_rating ON standings(season,rating DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS matches (
 id TEXT PRIMARY KEY, mode TEXT NOT NULL, status TEXT NOT NULL, season TEXT NOT NULL, code TEXT UNIQUE,
 x TEXT NOT NULL REFERENCES profiles(id), o TEXT REFERENCES profiles(id), invitee TEXT REFERENCES profiles(id), minutes INTEGER NOT NULL,
 state TEXT NOT NULL, details TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, nonce TEXT,
 updated INTEGER NOT NULL, seen_x INTEGER NOT NULL, seen_o INTEGER NOT NULL, share TEXT UNIQUE, CHECK(x!=o)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS match_x ON matches(x,updated DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS match_o ON matches(o,updated DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS match_invites ON matches(invitee,status);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS events (
 match_id TEXT NOT NULL REFERENCES matches(id), version INTEGER NOT NULL, actor TEXT NOT NULL,
 id TEXT NOT NULL, intent TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(match_id,version), UNIQUE(match_id,actor,id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS queue_entries (
 player TEXT PRIMARY KEY REFERENCES profiles(id),mode TEXT NOT NULL,minutes INTEGER NOT NULL, rating INTEGER NOT NULL,
 joined INTEGER NOT NULL, seen INTEGER NOT NULL, match_id TEXT REFERENCES matches(id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS pending_queue ON queue_entries(mode,minutes,match_id,joined);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS friendships (
 sender TEXT NOT NULL REFERENCES profiles(id), receiver TEXT NOT NULL REFERENCES profiles(id),
 accepted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(sender,receiver), CHECK(sender!=receiver)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS blocks (
 owner TEXT NOT NULL REFERENCES profiles(id), target TEXT NOT NULL REFERENCES profiles(id), PRIMARY KEY(owner,target), CHECK(owner!=target)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS reports (
 id TEXT PRIMARY KEY, reporter TEXT NOT NULL REFERENCES profiles(id),target TEXT NOT NULL REFERENCES profiles(id),reason TEXT NOT NULL,created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS training_progress (player TEXT NOT NULL REFERENCES profiles(id), item TEXT NOT NULL, PRIMARY KEY(player,item));
