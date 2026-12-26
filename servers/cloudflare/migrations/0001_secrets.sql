-- lookup_key, verifier and blob are base64. D1 sends binary values as JSON
-- number arrays, which use too much CPU time for a 1 MiB blob.
CREATE TABLE secrets (
  lookup_key TEXT NOT NULL PRIMARY KEY,
  verifier TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL, -- Unix seconds
  blob TEXT NOT NULL
) STRICT;

CREATE INDEX secrets_expires_at ON secrets (expires_at);
