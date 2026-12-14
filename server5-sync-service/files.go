package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type Folder struct {
	ID        int64     `json:"id"`
	ParentID  *int64    `json:"parentId"`
	Name      string    `json:"name"`
	Path      string    `json:"path"`
	CreatedAt time.Time `json:"createdAt"`
}

type File struct {
	ID         int64     `json:"id"`
	FolderID   *int64    `json:"folderId"`
	Name       string    `json:"name"`
	Path       string    `json:"path"`
	URL        string    `json:"url"`
	Size       int64     `json:"size"`
	Sha256     string    `json:"sha256"`
	Revision   int       `json:"revision"`
	UploadedBy string    `json:"uploadedBy"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// Result is the answer to every operation that touched the storage servers.
type Result struct {
	Ok     bool   `json:"ok"` // false: at least one server still needs a sync
	Action string `json:"action"`
	Path   string `json:"path"`
	Steps  []Step `json:"steps"`
	ID     int64  `json:"id,omitempty"`
}

const folderCols = `id, parent_id, name, path, created_at`
const fileCols = `f.id, f.folder_id, f.name, f.path, f.url, f.size, f.sha256, f.revision, COALESCE(u.username,''), f.updated_at`
const fileFrom = ` FROM files f LEFT JOIN users u ON u.id=f.uploaded_by `

type scanner interface{ Scan(...any) error }

func scanFolder(s scanner) (f Folder, err error) {
	err = s.Scan(&f.ID, &f.ParentID, &f.Name, &f.Path, &f.CreatedAt)
	return
}

func scanFile(s scanner) (f File, err error) {
	err = s.Scan(&f.ID, &f.FolderID, &f.Name, &f.Path, &f.URL, &f.Size, &f.Sha256, &f.Revision, &f.UploadedBy, &f.UpdatedAt)
	return
}

func validName(name string) error {
	switch {
	case name == "" || name == "." || name == "..":
		return bad("Enter a name.")
	case len(name) > 200:
		return bad("That name is too long. Use at most 200 characters.")
	case !utf8.ValidString(name), strings.ContainsAny(name, `\/:*?"<>|`), strings.IndexFunc(name, unicode.IsControl) >= 0:
		return bad(`A name can't contain any of these characters: \ / : * ? " < > |`)
	case strings.TrimSpace(name) != name || strings.HasSuffix(name, "."):
		return bad("A name can't start or end with a space, or end with a dot.")
	}
	return nil
}

func pathID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		return 0, errNotFound
	}
	return id, nil
}

func (a *App) folder(ctx context.Context, id int64) (Folder, error) {
	return scanFolder(a.db.QueryRowContext(ctx, `SELECT `+folderCols+` FROM folders WHERE id=$1`, id))
}

// file loads a file and checks the user's access to it.
func (a *App) file(r *http.Request, u *User, write bool) (File, error) {
	id, err := pathID(r)
	if err != nil {
		return File{}, err
	}
	f, err := scanFile(a.db.QueryRowContext(r.Context(), `SELECT `+fileCols+fileFrom+`WHERE f.id=$1`, id))
	if err != nil {
		return f, err
	}
	return f, a.need(r.Context(), u, f.Path, write)
}

// operation detaches from the browser: once started, replication finishes even
// if the tab is closed. Callers hold a.mu for its duration.
func operation(r *http.Request) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(r.Context()), 15*time.Minute)
}

// record writes the activity log and returns the result for the browser.
func (a *App) record(ctx context.Context, u *User, action, rel string, steps []Step) Result {
	res := Result{Ok: allOk(steps), Action: action, Path: rel, Steps: steps}
	js, _ := json.Marshal(steps)
	if _, err := a.db.ExecContext(ctx, `INSERT INTO activity(username, action, path, ok, steps) VALUES($1,$2,$3,$4,$5)`,
		u.Username, action, rel, res.Ok, string(js)); err != nil {
		log.Printf("activity log: %v", err)
	}
	return res
}

// mainFailed reports that server #2 refused the work, so nothing was changed.
func (a *App) mainFailed(ctx context.Context, u *User, action, rel string, s Step) error {
	a.record(ctx, u, action, rel, []Step{s})
	return &apiError{502, "Server 2 (main storage) could not complete this: " + s.Output}
}

func (a *App) tree(w http.ResponseWriter, r *http.Request, u *User) error {
	rows, err := a.db.QueryContext(r.Context(), `SELECT `+folderCols+` FROM folders f
		WHERE $1 OR split_part(f.path,'/',1) IN (
			SELECT t.path FROM folder_access fa JOIN folders t ON t.id=fa.folder_id JOIN users u ON u.id=$2
			WHERE fa.user_id=u.id OR fa.department_id=u.department_id)
		ORDER BY lower(name), name`, u.Admin(), u.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []Folder{}
	for rows.Next() {
		f, err := scanFolder(rows)
		if err != nil {
			return err
		}
		out = append(out, f)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return writeJSON(w, out)
}

// target reads ?folder=ID; no id means the root.
func (a *App) target(r *http.Request, u *User, write bool) (*Folder, error) {
	raw := r.URL.Query().Get("folder")
	if raw == "" {
		if write && !u.Admin() {
			return nil, &apiError{403, "Open one of your folders first. Only an administrator can add items here."}
		}
		return nil, nil
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return nil, errNotFound
	}
	f, err := a.folder(r.Context(), id)
	if err != nil {
		return nil, err
	}
	return &f, a.need(r.Context(), u, f.Path, write)
}

func (a *App) list(w http.ResponseWriter, r *http.Request, u *User) error {
	f, err := a.target(r, u, false)
	if err != nil {
		return err
	}
	canWrite := u.Admin()
	var id *int64
	if f != nil {
		id = &f.ID
		if _, canWrite, err = a.access(r.Context(), u, f.Path); err != nil {
			return err
		}
	}
	files := []File{}
	if f != nil || u.Admin() {
		rows, err := a.db.QueryContext(r.Context(), `SELECT `+fileCols+fileFrom+
			`WHERE f.folder_id IS NOT DISTINCT FROM $1 ORDER BY lower(f.name), f.name`, id)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			x, err := scanFile(rows)
			if err != nil {
				return err
			}
			files = append(files, x)
		}
		if err := rows.Err(); err != nil {
			return err
		}
	}
	return writeJSON(w, map[string]any{"folder": f, "files": files, "canWrite": canWrite})
}

func (a *App) createFolder(w http.ResponseWriter, r *http.Request, u *User) error {
	var in struct {
		ParentID *int64
		Name     string
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if err := validName(in.Name); err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	rel := in.Name
	if in.ParentID != nil {
		p, err := a.folder(r.Context(), *in.ParentID)
		if err != nil {
			return err
		}
		rel = p.Path + "/" + in.Name
	}
	if err := a.free(r.Context(), rel); err != nil {
		return err
	}
	ctx, cancel := operation(r)
	defer cancel()
	steps := a.store.Mkdir(ctx, rel)
	if !steps[0].Ok {
		return a.mainFailed(ctx, u, "Create folder", rel, steps[0])
	}
	var id int64
	if err := a.db.QueryRowContext(ctx, `INSERT INTO folders(parent_id, name, path, created_by) VALUES($1,$2,$3,$4) RETURNING id`,
		in.ParentID, in.Name, rel, u.ID).Scan(&id); err != nil {
		return err
	}
	res := a.record(ctx, u, "Create folder", rel, steps)
	res.ID = id
	return writeJSON(w, res)
}

// free fails when a folder or file already uses the path.
func (a *App) free(ctx context.Context, rel string) error {
	var taken bool
	if err := a.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM folders WHERE path=$1) OR EXISTS(SELECT 1 FROM files WHERE path=$1)`, rel).Scan(&taken); err != nil {
		return err
	}
	if taken {
		return &apiError{409, fmt.Sprintf("“%s” already exists in this folder.", path.Base(rel))}
	}
	return nil
}

func (a *App) deleteFolder(w http.ResponseWriter, r *http.Request, u *User) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	f, err := a.folder(r.Context(), id)
	if err != nil {
		return err
	}
	return a.remove(w, r, u, "Delete folder", f.Path, `DELETE FROM folders WHERE id=$1`, id)
}

func (a *App) deleteFile(w http.ResponseWriter, r *http.Request, u *User) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	f, err := a.file(r, u, true)
	if err != nil {
		return err
	}
	return a.remove(w, r, u, "Delete file", f.Path, `DELETE FROM files WHERE id=$1`, f.ID)
}

func (a *App) remove(w http.ResponseWriter, r *http.Request, u *User, action, rel, query string, id int64) error {
	ctx, cancel := operation(r)
	defer cancel()
	steps := a.store.Remove(ctx, rel)
	if !steps[0].Ok {
		return a.mainFailed(ctx, u, action, rel, steps[0])
	}
	if _, err := a.db.ExecContext(ctx, query, id); err != nil {
		return err
	}
	return writeJSON(w, a.record(ctx, u, action, rel, steps))
}

// upload receives the raw file body: POST /api/files?folder=ID&name=report.pdf[&new=1]
func (a *App) upload(w http.ResponseWriter, r *http.Request, u *User) error {
	name := r.URL.Query().Get("name")
	if err := validName(name); err != nil {
		return err
	}
	if _, err := a.target(r, u, true); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(a.store.staging, "upload-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	h := sha256.New()
	size, err := io.Copy(io.MultiWriter(tmp, h), http.MaxBytesReader(w, r.Body, a.maxUpload))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return &apiError{413, fmt.Sprintf("The file is larger than the %d MB limit.", a.maxUpload>>20)}
		}
		return bad("The upload was interrupted. Try again.")
	}
	if err := tmp.Close(); err != nil {
		return err
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	// The folder could have been removed while the file was arriving.
	f, err := a.target(r, u, true)
	if err != nil {
		return err
	}
	rel := name
	var folderID *int64
	if f != nil {
		rel, folderID = f.Path+"/"+name, &f.ID
	}
	var isFolder, exists bool
	if err := a.db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM folders WHERE path=$1), EXISTS(SELECT 1 FROM files WHERE path=$1)`, rel).Scan(&isFolder, &exists); err != nil {
		return err
	}
	if isFolder || (exists && r.URL.Query().Get("new") == "1") {
		return &apiError{409, fmt.Sprintf("“%s” already exists in this folder.", name)}
	}
	action := "Upload file"
	if exists {
		action = "Update file"
	}
	ctx, cancel := operation(r)
	defer cancel()
	steps := a.store.Put(ctx, tmp.Name(), rel)
	if !steps[0].Ok {
		return a.mainFailed(ctx, u, action, rel, steps[0])
	}
	var id int64
	if err := a.db.QueryRowContext(ctx, upsertFile+` RETURNING id`, folderID, name, rel, size, hex.EncodeToString(h.Sum(nil)), u.ID, time.Now()).Scan(&id); err != nil {
		return err
	}
	res := a.record(ctx, u, action, rel, steps)
	res.ID = id
	return writeJSON(w, res)
}

const upsertFile = `INSERT INTO files(folder_id, name, path, size, sha256, uploaded_by, updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)
	ON CONFLICT (path) DO UPDATE SET size=EXCLUDED.size, sha256=EXCLUDED.sha256, uploaded_by=EXCLUDED.uploaded_by,
	updated_at=EXCLUDED.updated_at, revision=files.revision+1`

// Types a browser may show inline. Everything else is always a download, so an
// uploaded HTML or SVG file can never run script on the web-app's origin.
var inline = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
}

// send streams a file from the first of the given servers that can provide it.
func (a *App) send(w http.ResponseWriter, r *http.Request, name, abs string, nodes ...*Node) error {
	var err error
	for _, n := range nodes {
		var st *Stream
		st, err = a.store.Open(r.Context(), n, abs)
		if err != nil {
			log.Printf("read %s: %v", abs, err)
			continue
		}
		defer st.Close()
		ct, disp := "application/octet-stream", "attachment"
		if t := inline[strings.ToLower(path.Ext(name))]; t != "" && r.URL.Query().Get("inline") == "1" {
			ct, disp = t, "inline"
		}
		h := w.Header()
		h.Set("Content-Type", ct)
		h.Set("Content-Length", strconv.FormatInt(st.Size, 10))
		h.Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": name}))
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Cache-Control", "no-store")
		h.Set("X-Served-By", n.Label)
		if _, err := io.Copy(w, st); err != nil {
			log.Printf("send %s: %v", abs, err)
		}
		return nil
	}
	return &apiError{502, "No storage server could provide this file. " + err.Error()}
}

func (a *App) download(w http.ResponseWriter, r *http.Request, u *User) error {
	f, err := a.file(r, u, false)
	if err != nil {
		return err
	}
	// Server #3 takes over reading when server #2 is down.
	return a.send(w, r, f.Name, path.Join(a.store.data, f.Path), a.store.main, a.store.standby)
}

func validVersion(v string) error {
	if _, err := time.Parse(stampFormat, v); err != nil {
		return errNotFound
	}
	return nil
}

func (a *App) fileVersions(w http.ResponseWriter, r *http.Request, u *User) error {
	f, err := a.file(r, u, false)
	if err != nil {
		return err
	}
	vs, err := a.store.Versions(r.Context(), f.Path)
	if err != nil {
		return &apiError{502, "The archive server did not answer. " + err.Error()}
	}
	return writeJSON(w, map[string]any{"file": f, "versions": vs})
}

func (a *App) downloadVersion(w http.ResponseWriter, r *http.Request, u *User) error {
	f, err := a.file(r, u, false)
	if err != nil {
		return err
	}
	v := r.PathValue("version")
	if err := validVersion(v); err != nil {
		return err
	}
	return a.send(w, r, f.Name, a.store.archived(f.Path, v), a.store.archive)
}

func (a *App) restoreVersion(w http.ResponseWriter, r *http.Request, u *User) error {
	var in struct{ Version string }
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if err := validVersion(in.Version); err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	f, err := a.file(r, u, true)
	if err != nil {
		return err
	}
	return a.restore(w, r, u, f.Path, in.Version)
}

func (a *App) restore(w http.ResponseWriter, r *http.Request, u *User, rel, version string) error {
	ctx, cancel := operation(r)
	defer cancel()
	steps := a.store.Restore(ctx, rel, version)
	if !steps[0].Ok {
		return a.mainFailed(ctx, u, "Restore file", rel, steps[0])
	}
	disk, err := a.store.Manifest(ctx, a.store.main)
	if err != nil {
		return err
	}
	if err := a.reconcile(ctx, u, disk); err != nil {
		return err
	}
	return writeJSON(w, a.record(ctx, u, "Restore file", rel, steps))
}
