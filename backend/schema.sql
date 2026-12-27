-- Schema for the baby diary. Applied on every start; every statement is idempotent.

-- One row per diary entry. Every data point is optional, an entry carries at least one.
-- Times are milliseconds since 1970-01-01 UTC, exactly as the browser sends them.
CREATE TABLE IF NOT EXISTS entries (
    id            text PRIMARY KEY,                 -- generated in the browser
    ts_ms         bigint  NOT NULL,                 -- when it happened
    feed_left     boolean NOT NULL DEFAULT false,
    feed_right    boolean NOT NULL DEFAULT false,
    urine         boolean NOT NULL DEFAULT false,
    stool         boolean NOT NULL DEFAULT false,
    sleep         text CHECK (sleep IN ('start', 'end')),  -- fell asleep / woke up
    temperature_c double precision,
    weight_g      double precision,
    height_cm     double precision,
    note          text    NOT NULL DEFAULT '',
    mark          text CHECK (mark IN ('highlight', 'important')),  -- marks the note
    created_ms    bigint  NOT NULL,
    updated_ms    bigint  NOT NULL,                 -- last change in a browser; the newer change wins
    deleted       boolean NOT NULL DEFAULT false,   -- deletions are kept so every device learns of them
    rev           bigint  NOT NULL                  -- server-side change counter, drives incremental sync
);
-- Columns added after the first release, for databases created before them.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS mark text CHECK (mark IN ('highlight', 'important'));

CREATE INDEX IF NOT EXISTS entries_rev_idx ON entries (rev);
CREATE INDEX IF NOT EXISTS entries_ts_idx ON entries (ts_ms);

CREATE SEQUENCE IF NOT EXISTS sync_rev;

-- Small shared values, currently only the baby's name and birth date under key 'baby'.
CREATE TABLE IF NOT EXISTS settings (
    key        text PRIMARY KEY,
    value      jsonb  NOT NULL,
    updated_ms bigint NOT NULL
);

-- Internal values such as the id of this database instance.
CREATE TABLE IF NOT EXISTS meta (
    key   text PRIMARY KEY,
    value text NOT NULL
);

-- Readable view for reports and ad-hoc queries: real timestamps, deleted entries left out.
CREATE OR REPLACE VIEW entry_log AS
SELECT id,
       to_timestamp(ts_ms / 1000.0) AS at,
       feed_left, feed_right, urine, stool, sleep,
       temperature_c, weight_g, height_cm, note,
       to_timestamp(created_ms / 1000.0) AS created_at,
       to_timestamp(updated_ms / 1000.0) AS updated_at,
       mark                              -- new columns go last: a view can only grow at its end
FROM entries
WHERE NOT deleted;
