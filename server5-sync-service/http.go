package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"

	"github.com/lib/pq"
)

type apiError struct {
	code int
	msg  string
}

func (e *apiError) Error() string { return e.msg }

func bad(msg string) error { return &apiError{400, msg} }

var errNotFound = &apiError{404, "This item no longer exists, or you do not have access to it."}

type handler func(http.ResponseWriter, *http.Request, *User) error

func (a *App) routes() http.Handler {
	mux := http.NewServeMux()
	user := func(p string, h handler) { mux.Handle(p, a.wrap(h, false)) }
	admin := func(p string, h handler) { mux.Handle(p, a.wrap(h, true)) }

	mux.HandleFunc("POST /api/login", func(w http.ResponseWriter, r *http.Request) {
		if err := a.login(w, r); err != nil {
			writeErr(w, r, err)
		}
	})
	user("POST /api/logout", a.logout)
	user("GET /api/me", func(w http.ResponseWriter, _ *http.Request, u *User) error { return writeJSON(w, u) })

	user("GET /api/tree", a.tree)
	user("GET /api/list", a.list)
	user("POST /api/files", a.upload)
	user("GET /api/files/{id}/download", a.download)
	user("DELETE /api/files/{id}", a.deleteFile)
	user("GET /api/files/{id}/versions", a.fileVersions)
	user("GET /api/files/{id}/versions/{version}", a.downloadVersion)
	user("POST /api/files/{id}/restore", a.restoreVersion)

	admin("POST /api/folders", a.createFolder)
	admin("DELETE /api/folders/{id}", a.deleteFolder)
	admin("GET /api/folders/{id}/access", a.getAccess)
	admin("PUT /api/folders/{id}/access", a.setAccess)

	admin("POST /api/sync", a.sync)
	admin("GET /api/compare", a.compare)
	admin("GET /api/servers", a.servers)
	admin("GET /api/archive", a.archiveBin)
	admin("POST /api/archive/restore", a.archiveRestore)
	admin("GET /api/activity", a.activity)

	admin("GET /api/users", a.listUsers)
	admin("POST /api/users", a.createUser)
	admin("PATCH /api/users/{id}", a.updateUser)
	admin("DELETE /api/users/{id}", a.deleteUser)
	admin("POST /api/departments", a.createDepartment)
	admin("DELETE /api/departments/{id}", a.deleteDepartment)
	return mux
}

func (a *App) wrap(h handler, adminOnly bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(cookieName)
		if err != nil {
			writeErr(w, r, &apiError{401, "Please sign in."})
			return
		}
		u, err := a.session(r.Context(), c.Value)
		if err == nil && adminOnly && !u.Admin() {
			err = &apiError{403, "Only an administrator can do this."}
		}
		if err == nil {
			err = h(w, r, u)
		}
		if err != nil {
			writeErr(w, r, err)
		}
	})
}

func writeErr(w http.ResponseWriter, r *http.Request, err error) {
	code, msg := 500, "The sync service hit an unexpected error. Check its log on Server 5."
	var ae *apiError
	var pe *pq.Error
	switch {
	case errors.As(err, &ae):
		code, msg = ae.code, ae.msg
	case errors.Is(err, sql.ErrNoRows):
		code, msg = 404, errNotFound.msg
	case errors.As(err, &pe) && pe.Code == "23505":
		code, msg = 409, "That name is already in use."
	case errors.As(err, &pe) && pe.Code == "23503":
		code, msg = 400, "That refers to something that no longer exists."
	default:
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

func writeJSON(w http.ResponseWriter, v any) error {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	return json.NewEncoder(w).Encode(v)
}

func readJSON(w http.ResponseWriter, r *http.Request, v any) error {
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(v) != nil {
		return bad("The request could not be read.")
	}
	return nil
}
