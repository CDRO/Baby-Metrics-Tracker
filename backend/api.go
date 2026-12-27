package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"time"
	"unicode/utf8"
)

// Entry is one diary entry, in the shape the browser stores and sends it.
// Times are milliseconds since the Unix epoch.
type Entry struct {
	ID      string   `json:"id"`
	TS      int64    `json:"ts"`
	Created int64    `json:"created"`
	Updated int64    `json:"updated"`
	Deleted bool     `json:"deleted"`
	Left    bool     `json:"left"`
	Right   bool     `json:"right"`
	Urine   bool     `json:"urine"`
	Stool   bool     `json:"stool"`
	Sleep   *string  `json:"sleep"`  // "start", "end" or null
	Temp    *float64 `json:"temp"`   // °C
	Weight  *float64 `json:"weight"` // g
	Height  *float64 `json:"height"` // cm
	Note    string   `json:"note"`
	Mark    *string  `json:"mark"` // marks the note: "highlight", "important" or null
}

// Baby holds the shared settings shown in the header.
type Baby struct {
	Name    string `json:"name"`
	Birth   string `json:"birth"` // YYYY-MM-DD or empty
	Updated int64  `json:"updated"`
}

// Store is what the HTTP layer needs from the database.
type Store interface {
	// Sync writes the given entries and settings (the newer change wins) and returns
	// every entry changed after revision since, the revision the caller is now at,
	// and the current settings.
	Sync(ctx context.Context, since int64, entries []Entry, baby *Baby) (rev int64, changed []Entry, current *Baby, err error)
	Ping(ctx context.Context) error
	// InstanceID identifies this database. Browsers upload their full copy when it changes.
	InstanceID() string
}

type syncRequest struct {
	Since   int64             `json:"since"`
	Entries []json.RawMessage `json:"entries"`
	Baby    *Baby             `json:"baby"`
}

type syncResponse struct {
	Server   string   `json:"server"`
	Rev      int64    `json:"rev"`
	Entries  []Entry  `json:"entries"`
	Baby     *Baby    `json:"baby"`
	Rejected []string `json:"rejected,omitempty"`
}

const (
	maxBodyBytes  = 4 << 20
	maxEntries    = 2000
	maxNoteRunes  = 2000
	maxNameRunes  = 40
	maxTimeMillis = 4102444800000 // 2100-01-01, guards against garbage timestamps
)

var idPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// validate checks one entry against the same limits the form applies.
func (e *Entry) validate() error {
	if !idPattern.MatchString(e.ID) {
		return errors.New("invalid id")
	}
	if e.TS <= 0 || e.TS > maxTimeMillis || e.Updated <= 0 || e.Updated > maxTimeMillis || e.Created < 0 || e.Created > maxTimeMillis {
		return errors.New("timestamp out of range")
	}
	if e.Sleep != nil && *e.Sleep == "" {
		e.Sleep = nil
	}
	if e.Sleep != nil && *e.Sleep != "start" && *e.Sleep != "end" {
		return errors.New("sleep must be start or end")
	}
	if e.Temp != nil && (*e.Temp < 30 || *e.Temp > 45) {
		return errors.New("temperature out of range")
	}
	if e.Weight != nil && (*e.Weight < 300 || *e.Weight > 30000) {
		return errors.New("weight out of range")
	}
	if e.Height != nil && (*e.Height < 20 || *e.Height > 130) {
		return errors.New("height out of range")
	}
	if !utf8.ValidString(e.Note) || utf8.RuneCountInString(e.Note) > maxNoteRunes {
		return errors.New("note too long")
	}
	if e.Mark != nil && (*e.Mark == "" || e.Note == "") {
		e.Mark = nil // only a note can be marked
	}
	if e.Mark != nil && *e.Mark != "highlight" && *e.Mark != "important" {
		return errors.New("mark must be highlight or important")
	}
	if e.Created == 0 {
		e.Created = e.TS
	}
	return nil
}

func (b *Baby) validate() error {
	if !utf8.ValidString(b.Name) || utf8.RuneCountInString(b.Name) > maxNameRunes {
		return errors.New("name too long")
	}
	if b.Birth != "" {
		if _, err := time.Parse("2006-01-02", b.Birth); err != nil {
			return errors.New("birth must be YYYY-MM-DD")
		}
	}
	if b.Updated <= 0 || b.Updated > maxTimeMillis {
		return errors.New("timestamp out of range")
	}
	return nil
}

// newHandler wires the API and the static frontend into one handler.
func newHandler(store Store, staticDir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		if err := store.Ping(ctx); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "database unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /api/sync", func(w http.ResponseWriter, r *http.Request) {
		since, _ := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
		respondSync(w, r, store, since, nil, nil, nil)
	})
	mux.HandleFunc("POST /api/sync", func(w http.ResponseWriter, r *http.Request) {
		// Requiring JSON keeps other websites from posting here through a plain form.
		if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
			writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
			return
		}
		var req syncRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "request body is not valid JSON or too large")
			return
		}
		if len(req.Entries) > maxEntries {
			writeError(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("at most %d entries per request", maxEntries))
			return
		}
		// Entries are checked one by one, so a single broken entry cannot block a browser's queue.
		entries := make([]Entry, 0, len(req.Entries))
		var rejected []string
		for _, raw := range req.Entries {
			var e Entry
			if err := json.Unmarshal(raw, &e); err != nil || e.validate() != nil {
				var probe struct {
					ID string `json:"id"`
				}
				if json.Unmarshal(raw, &probe) == nil && probe.ID != "" {
					rejected = append(rejected, probe.ID)
				}
				continue
			}
			entries = append(entries, e)
		}
		if req.Baby != nil && req.Baby.validate() != nil {
			req.Baby = nil
		}
		respondSync(w, r, store, req.Since, entries, req.Baby, rejected)
	})
	mux.Handle("/api/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "unknown API path")
	}))
	mux.Handle("/", staticFiles(staticDir))
	return logRequests(mux)
}

func respondSync(w http.ResponseWriter, r *http.Request, store Store, since int64, entries []Entry, baby *Baby, rejected []string) {
	if since < 0 {
		since = 0
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	rev, changed, current, err := store.Sync(ctx, since, entries, baby)
	if err != nil {
		slog.Error("sync failed", "err", err)
		writeError(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	if changed == nil {
		changed = []Entry{}
	}
	writeJSON(w, http.StatusOK, syncResponse{Server: store.InstanceID(), Rev: rev, Entries: changed, Baby: current, Rejected: rejected})
}

// staticFiles serves the frontend. Files are revalidated on every load so an update
// reaches the browsers at once; the service worker keeps a copy for offline use.
func staticFiles(dir string) http.Handler {
	files := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "no-cache")
		h.Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		files.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Warn("writing response failed", "err", err)
	}
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

// logRequests logs API calls and failed requests; routine static hits and health probes stay quiet.
func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		if r.URL.Path == "/api/health" && rec.status < 400 {
			return
		}
		if rec.status >= 400 || r.Method != http.MethodGet {
			slog.Info("request", "method", r.Method, "path", r.URL.Path, "status", rec.status, "ms", time.Since(start).Milliseconds())
		}
	})
}
