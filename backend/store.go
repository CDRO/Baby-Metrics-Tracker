package main

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var schemaSQL string

// lockKey serialises schema setup and writers, so revisions become visible in order
// and an incremental sync can never skip a change that commits late.
const lockKey = 0x62616279 // "baby"

type pgStore struct {
	pool     *pgxpool.Pool
	instance string
}

// openStore connects to PostgreSQL, waits for it to accept connections and applies the schema.
// An empty url makes the driver read the standard PG* environment variables.
func openStore(ctx context.Context, url string) (*pgStore, error) {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, fmt.Errorf("database configuration: %w", err)
	}
	deadline := time.Now().Add(60 * time.Second)
	for {
		pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		err = pool.Ping(pingCtx)
		cancel()
		if err == nil {
			break
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			pool.Close()
			return nil, fmt.Errorf("database not reachable: %w", err)
		}
		slog.Info("waiting for database", "err", err)
		select {
		case <-ctx.Done():
		case <-time.After(2 * time.Second):
		}
	}
	s := &pgStore{pool: pool}
	if err := s.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return s, nil
}

func (s *pgStore) migrate(ctx context.Context) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", int64(lockKey)); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, schemaSQL); err != nil {
		return fmt.Errorf("applying schema: %w", err)
	}
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "INSERT INTO meta (key, value) VALUES ('instance', $1) ON CONFLICT (key) DO NOTHING", hex.EncodeToString(buf)); err != nil {
		return err
	}
	if err := tx.QueryRow(ctx, "SELECT value FROM meta WHERE key = 'instance'").Scan(&s.instance); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *pgStore) Close()                         { s.pool.Close() }
func (s *pgStore) InstanceID() string             { return s.instance }
func (s *pgStore) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

const upsertEntry = `
INSERT INTO entries (id, ts_ms, feed_left, feed_right, urine, stool, sleep, temperature_c, weight_g, height_cm,
                     note, mark, created_ms, updated_ms, deleted, rev)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, nextval('sync_rev'))
ON CONFLICT (id) DO UPDATE SET
    ts_ms = EXCLUDED.ts_ms, feed_left = EXCLUDED.feed_left, feed_right = EXCLUDED.feed_right,
    urine = EXCLUDED.urine, stool = EXCLUDED.stool, sleep = EXCLUDED.sleep,
    temperature_c = EXCLUDED.temperature_c, weight_g = EXCLUDED.weight_g, height_cm = EXCLUDED.height_cm,
    note = EXCLUDED.note, mark = EXCLUDED.mark, updated_ms = EXCLUDED.updated_ms, deleted = EXCLUDED.deleted, rev = EXCLUDED.rev
WHERE EXCLUDED.updated_ms > entries.updated_ms`

const upsertBaby = `
INSERT INTO settings (key, value, updated_ms) VALUES ('baby', $1, $2)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_ms = EXCLUDED.updated_ms
WHERE EXCLUDED.updated_ms > settings.updated_ms`

const selectChanged = `
SELECT id, ts_ms, feed_left, feed_right, urine, stool, sleep, temperature_c, weight_g, height_cm,
       note, mark, created_ms, updated_ms, deleted, rev
FROM entries WHERE rev > $1 ORDER BY rev`

func (s *pgStore) Sync(ctx context.Context, since int64, entries []Entry, baby *Baby) (int64, []Entry, *Baby, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return 0, nil, nil, err
	}
	defer tx.Rollback(ctx)

	if len(entries) > 0 || baby != nil {
		batch := &pgx.Batch{}
		batch.Queue("SELECT pg_advisory_xact_lock($1)", int64(lockKey))
		for _, e := range entries {
			batch.Queue(upsertEntry, e.ID, e.TS, e.Left, e.Right, e.Urine, e.Stool, e.Sleep, e.Temp, e.Weight, e.Height,
				e.Note, e.Mark, e.Created, e.Updated, e.Deleted)
		}
		if baby != nil {
			value, err := json.Marshal(map[string]string{"name": baby.Name, "birth": baby.Birth})
			if err != nil {
				return 0, nil, nil, err
			}
			batch.Queue(upsertBaby, value, baby.Updated)
		}
		if err := tx.SendBatch(ctx, batch).Close(); err != nil {
			return 0, nil, nil, fmt.Errorf("writing entries: %w", err)
		}
	}

	// The caller's new revision is the highest one it was actually sent, never a separately
	// read maximum: that way a change committing between two statements cannot be skipped.
	rev := since
	rows, err := tx.Query(ctx, selectChanged, since)
	if err != nil {
		return 0, nil, nil, err
	}
	changed, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Entry, error) {
		var e Entry
		var r int64
		err := row.Scan(&e.ID, &e.TS, &e.Left, &e.Right, &e.Urine, &e.Stool, &e.Sleep, &e.Temp, &e.Weight, &e.Height,
			&e.Note, &e.Mark, &e.Created, &e.Updated, &e.Deleted, &r)
		if r > rev {
			rev = r
		}
		return e, err
	})
	if err != nil {
		return 0, nil, nil, err
	}

	var current *Baby
	var value []byte
	var updated int64
	switch err := tx.QueryRow(ctx, "SELECT value, updated_ms FROM settings WHERE key = 'baby'").Scan(&value, &updated); {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return 0, nil, nil, err
	default:
		current = &Baby{Updated: updated}
		if err := json.Unmarshal(value, current); err != nil {
			return 0, nil, nil, err
		}
	}
	return rev, changed, current, tx.Commit(ctx)
}
