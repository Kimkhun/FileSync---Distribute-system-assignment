package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"sort"
	"strings"
	"unicode/utf8"
)

// sync is the "Sync" button.
//
//	mode "mirror"  servers #3 and #4 are made equal to server #2
//	mode "merge"   first copy files that only #3 or #4 still have back to #2, then mirror
func (a *App) sync(w http.ResponseWriter, r *http.Request, u *User) error {
	var in struct {
		Mode  string
		Force bool
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if in.Mode != "mirror" && in.Mode != "merge" {
		return bad("Unknown sync mode.")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	ctx, cancel := operation(r)
	defer cancel()
	action := "Sync"
	var steps []Step
	if in.Mode == "merge" {
		action = "Restore missing and sync"
		steps = a.store.PullMissing(ctx)
	}
	disk, err := a.store.Manifest(ctx, a.store.main)
	if err != nil {
		return a.mainFailed(ctx, u, action, "", Step{Server: "main", Action: "Read file list", Output: err.Error()})
	}
	// A replaced or wiped disk on server #2 must not silently empty the others.
	var known int
	if err := a.db.QueryRowContext(ctx, `SELECT count(*) FROM files`).Scan(&known); err != nil {
		return err
	}
	onDisk := 0
	for _, e := range disk {
		if !e.Dir {
			onDisk++
		}
	}
	if in.Mode == "mirror" && onDisk == 0 && known > 0 && !in.Force {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(409)
		return json.NewEncoder(w).Encode(map[string]any{"code": "main_empty",
			"error": "Server 2 has no files, but the database lists some. Syncing now would empty the other servers too."})
	}
	steps = append(steps, Step{Server: a.store.main.Key, Ok: true, Action: fmt.Sprintf("Source: %d files, %d folders", onDisk, len(disk)-onDisk)})
	steps = append(steps, a.store.Mirror(ctx)...)
	// Prove it: read all three disks again and compare SHA-256 checksums.
	cmp, lists := a.store.Compare(ctx)
	if m, ok := lists["main"]; ok {
		if err := a.reconcile(ctx, u, m); err != nil {
			return err
		}
	}
	res := a.record(ctx, u, action, "", steps)
	return writeJSON(w, map[string]any{"ok": res.Ok && cmp.Identical, "action": action, "path": "", "steps": steps, "compare": cmp})
}

func (a *App) compare(w http.ResponseWriter, r *http.Request, _ *User) error {
	c, _ := a.store.Compare(r.Context())
	return writeJSON(w, c)
}

func (a *App) servers(w http.ResponseWriter, r *http.Request, _ *User) error {
	return writeJSON(w, a.store.Health(r.Context()))
}

// archiveBin lists what server #4 still has for files that are gone from server #2.
func (a *App) archiveBin(w http.ResponseWriter, r *http.Request, _ *User) error {
	live := map[string]bool{}
	if err := eachRow(r.Context(), a.db, `SELECT path FROM files`, func(s scanner) error {
		var p string
		err := s.Scan(&p)
		live[p] = true
		return err
	}); err != nil {
		return err
	}
	disk, err := a.store.list(r.Context(), a.store.archive, a.store.data, false)
	var kept []Version
	if err == nil {
		kept, err = a.store.Versions(r.Context(), "")
	}
	if err != nil {
		return &apiError{502, "The archive server did not answer. " + err.Error()}
	}
	out := []Version{}
	seen := map[string]bool{}
	for p, e := range disk {
		if !e.Dir && !live[p] {
			out = append(out, Version{"", p, e.Size, e.Mtime})
			seen[p] = true
		}
	}
	for _, v := range kept { // newest first, so only the latest copy is listed
		if !live[v.Path] && !seen[v.Path] {
			out = append(out, v)
			seen[v.Path] = true
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return writeJSON(w, out)
}

func (a *App) archiveRestore(w http.ResponseWriter, r *http.Request, u *User) error {
	var in struct{ Path, Version string }
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if in.Path == "" || path.Clean("/"+in.Path) != "/"+in.Path || strings.ContainsRune(in.Path, 0) {
		return errNotFound
	}
	if in.Version != "" {
		if err := validVersion(in.Version); err != nil {
			return err
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	// Something new may use the name by now; don't overwrite it.
	if err := a.free(r.Context(), in.Path); err != nil {
		return err
	}
	return a.restore(w, r, u, in.Path, in.Version)
}

// reconcile makes the database match what is really on server #2's disk.
func (a *App) reconcile(ctx context.Context, u *User, disk map[string]Entry) error {
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	folders := map[string]int64{}
	if err := eachRow(ctx, tx, `SELECT path, id FROM folders`, func(s scanner) error {
		var p string
		var id int64
		err := s.Scan(&p, &id)
		folders[p] = id
		return err
	}); err != nil {
		return err
	}
	files := map[string]string{}
	if err := eachRow(ctx, tx, `SELECT path, sha256 FROM files`, func(s scanner) error {
		var p, sum string
		err := s.Scan(&p, &sum)
		files[p] = sum
		return err
	}); err != nil {
		return err
	}

	for p := range files {
		if e, ok := disk[p]; !ok || e.Dir {
			if _, err := tx.ExecContext(ctx, `DELETE FROM files WHERE path=$1`, p); err != nil {
				return err
			}
		}
	}
	for p := range folders {
		if e, ok := disk[p]; !ok || !e.Dir {
			if _, err := tx.ExecContext(ctx, `DELETE FROM folders WHERE path=$1`, p); err != nil {
				return err
			}
			delete(folders, p)
		}
	}

	paths := make([]string, 0, len(disk))
	for p := range disk {
		if utf8.ValidString(p) {
			paths = append(paths, p)
		}
	}
	sort.Strings(paths) // a folder always sorts before what is inside it
	for _, p := range paths {
		e := disk[p]
		var parent *int64
		if d := path.Dir(p); d != "." {
			id, ok := folders[d]
			if !ok {
				continue
			}
			parent = &id
		}
		if e.Dir {
			if _, ok := folders[p]; !ok {
				var id int64
				if err := tx.QueryRowContext(ctx, `INSERT INTO folders(parent_id, name, path, created_by) VALUES($1,$2,$3,$4) RETURNING id`,
					parent, path.Base(p), p, u.ID).Scan(&id); err != nil {
					return err
				}
				folders[p] = id
			}
		} else if sum, ok := files[p]; !ok || sum != e.Sha256 {
			if _, err := tx.ExecContext(ctx, upsertFile, parent, path.Base(p), p, e.Size, e.Sha256, u.ID, e.Mtime); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

type querier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func eachRow(ctx context.Context, q querier, query string, f func(scanner) error, args ...any) error {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err := f(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}
