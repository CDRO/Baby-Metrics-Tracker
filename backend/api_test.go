package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// fakeStore keeps entries in memory with the same "newer change wins" rule as the database.
type fakeStore struct {
	entries map[string]Entry
	revs    map[string]int64
	rev     int64
	baby    *Baby
}

func newFakeStore() *fakeStore {
	return &fakeStore{entries: map[string]Entry{}, revs: map[string]int64{}}
}

func (f *fakeStore) InstanceID() string         { return "test-instance" }
func (f *fakeStore) Ping(context.Context) error { return nil }
func (f *fakeStore) Sync(_ context.Context, since int64, entries []Entry, baby *Baby) (int64, []Entry, *Baby, error) {
	for _, e := range entries {
		if old, ok := f.entries[e.ID]; ok && old.Updated >= e.Updated {
			continue
		}
		f.rev++
		f.entries[e.ID], f.revs[e.ID] = e, f.rev
	}
	if baby != nil && (f.baby == nil || baby.Updated > f.baby.Updated) {
		f.baby = baby
	}
	rev := since
	var changed []Entry
	for id, r := range f.revs {
		if r > since {
			changed = append(changed, f.entries[id])
			if r > rev {
				rev = r
			}
		}
	}
	return rev, changed, f.baby, nil
}

func testHandler(t *testing.T) (http.Handler, *fakeStore) {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!DOCTYPE html><title>t</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	store := newFakeStore()
	return newHandler(store, dir), store
}

func post(t *testing.T, h http.Handler, body string) (*httptest.ResponseRecorder, syncResponse) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/sync", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var res syncResponse
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
			t.Fatalf("response is not JSON: %v", err)
		}
	}
	return rec, res
}

func TestSyncStoresAndReturnsEntries(t *testing.T) {
	h, store := testHandler(t)
	rec, res := post(t, h, `{"since":0,"entries":[
		{"id":"a-1","ts":1798275600000,"created":1798275600000,"updated":1798275600000,"left":true,"urine":true,"temp":37.2,"weight":3450,"note":"ok","mark":"highlight"},
		{"id":"a-2","ts":1798275700000,"updated":1798275700000,"sleep":"start"}]}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	if res.Rev != 2 || len(res.Entries) != 2 || res.Server != "test-instance" || len(res.Rejected) != 0 {
		t.Fatalf("unexpected response: %+v", res)
	}
	if e := store.entries["a-1"]; !e.Left || !e.Urine || e.Temp == nil || *e.Temp != 37.2 || *e.Weight != 3450 || e.Note != "ok" || e.Mark == nil || *e.Mark != "highlight" {
		t.Fatalf("entry not stored as sent: %+v", e)
	}
	if e := store.entries["a-2"]; e.Sleep == nil || *e.Sleep != "start" || e.Created != e.TS {
		t.Fatalf("sleep entry not stored as sent: %+v", e)
	}

	// A second device that is already at revision 2 gets nothing new.
	if _, res := post(t, h, `{"since":2,"entries":[]}`); res.Rev != 2 || len(res.Entries) != 0 {
		t.Fatalf("expected no changes, got %+v", res)
	}
}

func TestNewerChangeWins(t *testing.T) {
	h, store := testHandler(t)
	post(t, h, `{"entries":[{"id":"x","ts":1000,"updated":2000,"note":"new"}]}`)
	post(t, h, `{"entries":[{"id":"x","ts":1000,"updated":1500,"note":"old"}]}`)
	if got := store.entries["x"].Note; got != "new" {
		t.Fatalf("older change overwrote newer one: %q", got)
	}
	post(t, h, `{"entries":[{"id":"x","ts":1000,"updated":3000,"deleted":true}]}`)
	if !store.entries["x"].Deleted {
		t.Fatal("deletion was not stored")
	}
}

func TestBrokenEntriesAreRejectedOneByOne(t *testing.T) {
	h, store := testHandler(t)
	rec, res := post(t, h, `{"entries":[
		{"id":"good","ts":1000,"updated":1000,"stool":true},
		{"id":"hot","ts":1000,"updated":1000,"temp":99},
		{"id":"frac","ts":1000.5,"updated":1000},
		{"id":"bad id!","ts":1000,"updated":1000},
		{"id":"nap","ts":1000,"updated":1000,"sleep":"maybe"},
		{"id":"flag","ts":1000,"updated":1000,"note":"x","mark":"urgent"},
		{"ts":1000,"updated":1000}]}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	if len(store.entries) != 1 || !store.entries["good"].Stool {
		t.Fatalf("expected only the good entry, got %+v", store.entries)
	}
	want := map[string]bool{"hot": true, "frac": true, "bad id!": true, "nap": true, "flag": true}
	if len(res.Rejected) != len(want) {
		t.Fatalf("rejected = %v", res.Rejected)
	}
	for _, id := range res.Rejected {
		if !want[id] {
			t.Fatalf("unexpected rejected id %q in %v", id, res.Rejected)
		}
	}
}

func TestMarkNeedsANote(t *testing.T) {
	h, store := testHandler(t)
	post(t, h, `{"entries":[
		{"id":"m1","ts":1000,"updated":1000,"note":"Arzt anrufen","mark":"important"},
		{"id":"m2","ts":1000,"updated":1000,"urine":true,"mark":"highlight"},
		{"id":"m3","ts":1000,"updated":1000,"note":"ohne","mark":""}]}`)
	if m := store.entries["m1"].Mark; m == nil || *m != "important" {
		t.Fatalf("mark not stored: %v", m)
	}
	if store.entries["m2"].Mark != nil || store.entries["m3"].Mark != nil {
		t.Fatal("a mark without a note, or an empty mark, must be dropped")
	}
}

func TestBabySettings(t *testing.T) {
	h, store := testHandler(t)
	_, res := post(t, h, `{"baby":{"name":"Mila","birth":"2026-12-20","updated":5}}`)
	if res.Baby == nil || res.Baby.Name != "Mila" || res.Baby.Birth != "2026-12-20" {
		t.Fatalf("baby not returned: %+v", res.Baby)
	}
	post(t, h, `{"baby":{"name":"X","birth":"20.12.2026","updated":9}}`)
	if store.baby.Name != "Mila" {
		t.Fatal("invalid birth date was stored")
	}
}

func TestRequestChecks(t *testing.T) {
	h, _ := testHandler(t)
	cases := []struct {
		name, method, path, contentType, body string
		want                                  int
	}{
		{"form post is refused", http.MethodPost, "/api/sync", "application/x-www-form-urlencoded", "a=b", http.StatusUnsupportedMediaType},
		{"broken json", http.MethodPost, "/api/sync", "application/json", "{", http.StatusBadRequest},
		{"read-only sync", http.MethodGet, "/api/sync?since=0", "", "", http.StatusOK},
		{"health", http.MethodGet, "/api/health", "", "", http.StatusOK},
		{"unknown api path", http.MethodGet, "/api/nope", "", "", http.StatusNotFound},
		{"frontend", http.MethodGet, "/", "", "", http.StatusOK},
	}
	for _, c := range cases {
		req := httptest.NewRequest(c.method, c.path, strings.NewReader(c.body))
		if c.contentType != "" {
			req.Header.Set("Content-Type", c.contentType)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != c.want {
			t.Errorf("%s: status %d, want %d", c.name, rec.Code, c.want)
		}
	}
}
