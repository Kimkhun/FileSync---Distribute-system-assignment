package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

var done = map[string]bool{"ok": true}

func (a *App) activity(w http.ResponseWriter, r *http.Request, _ *User) error {
	type item struct {
		ID       int64           `json:"id"`
		At       time.Time       `json:"at"`
		Username string          `json:"username"`
		Action   string          `json:"action"`
		Path     string          `json:"path"`
		Ok       bool            `json:"ok"`
		Steps    json.RawMessage `json:"steps"`
	}
	out := []item{}
	if err := eachRow(r.Context(), a.db, `SELECT id, at, username, action, path, ok, steps FROM activity ORDER BY id DESC LIMIT 200`, func(s scanner) error {
		var i item
		var steps []byte
		err := s.Scan(&i.ID, &i.At, &i.Username, &i.Action, &i.Path, &i.Ok, &steps)
		i.Steps = steps
		out = append(out, i)
		return err
	}); err != nil {
		return err
	}
	return writeJSON(w, out)
}

/* ---------- folder permissions ---------- */

type grant struct {
	UserID       *int64 `json:"userId"`
	DepartmentID *int64 `json:"departmentId"`
	CanWrite     bool   `json:"canWrite"`
}

// topFolder resolves any folder to the top-level one that carries its permissions.
func (a *App) topFolder(r *http.Request) (Folder, error) {
	id, err := pathID(r)
	if err != nil {
		return Folder{}, err
	}
	f, err := a.folder(r.Context(), id)
	if err != nil || f.ParentID == nil {
		return f, err
	}
	top, _, _ := strings.Cut(f.Path, "/")
	return scanFolder(a.db.QueryRowContext(r.Context(), `SELECT `+folderCols+` FROM folders WHERE path=$1`, top))
}

func (a *App) getAccess(w http.ResponseWriter, r *http.Request, _ *User) error {
	f, err := a.topFolder(r)
	if err != nil {
		return err
	}
	grants := []grant{}
	if err := eachRow(r.Context(), a.db, `SELECT user_id, department_id, can_write FROM folder_access WHERE folder_id=$1 ORDER BY id`, func(s scanner) error {
		var g grant
		err := s.Scan(&g.UserID, &g.DepartmentID, &g.CanWrite)
		grants = append(grants, g)
		return err
	}, f.ID); err != nil {
		return err
	}
	return writeJSON(w, map[string]any{"folder": f, "grants": grants})
}

func (a *App) setAccess(w http.ResponseWriter, r *http.Request, u *User) error {
	var in struct{ Grants []grant }
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	f, err := a.topFolder(r)
	if err != nil {
		return err
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(r.Context(), `DELETE FROM folder_access WHERE folder_id=$1`, f.ID); err != nil {
		return err
	}
	for _, g := range in.Grants {
		if (g.UserID == nil) == (g.DepartmentID == nil) {
			return bad("Each entry must be one user or one department.")
		}
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO folder_access(folder_id, user_id, department_id, can_write) VALUES($1,$2,$3,$4)`,
			f.ID, g.UserID, g.DepartmentID, g.CanWrite); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	a.record(r.Context(), u, "Change permissions", f.Path, []Step{})
	return writeJSON(w, done)
}

/* ---------- users and departments ---------- */

func (a *App) listUsers(w http.ResponseWriter, r *http.Request, _ *User) error {
	type dept struct {
		ID    int64  `json:"id"`
		Name  string `json:"name"`
		Users int    `json:"users"`
	}
	type user struct {
		ID           int64  `json:"id"`
		Username     string `json:"username"`
		FullName     string `json:"fullName"`
		Role         string `json:"role"`
		DepartmentID *int64 `json:"departmentId"`
	}
	users, depts := []user{}, []dept{}
	if err := eachRow(r.Context(), a.db, `SELECT id, username, full_name, role, department_id FROM users ORDER BY username`, func(s scanner) error {
		var x user
		err := s.Scan(&x.ID, &x.Username, &x.FullName, &x.Role, &x.DepartmentID)
		users = append(users, x)
		return err
	}); err != nil {
		return err
	}
	if err := eachRow(r.Context(), a.db, `SELECT d.id, d.name, count(u.id) FROM departments d
		LEFT JOIN users u ON u.department_id=d.id GROUP BY d.id ORDER BY d.name`, func(s scanner) error {
		var x dept
		err := s.Scan(&x.ID, &x.Name, &x.Users)
		depts = append(depts, x)
		return err
	}); err != nil {
		return err
	}
	return writeJSON(w, map[string]any{"users": users, "departments": depts})
}

func (a *App) createUser(w http.ResponseWriter, r *http.Request, _ *User) error {
	var in struct {
		Username, FullName, Password, Role string
		DepartmentID                       *int64
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if err := validUser(in.Username, in.Password, in.Role); err != nil {
		return err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	if _, err := a.db.ExecContext(r.Context(), `INSERT INTO users(username, full_name, password_hash, role, department_id) VALUES($1,$2,$3,$4,$5)`,
		strings.ToLower(in.Username), strings.TrimSpace(in.FullName), string(hash), in.Role, in.DepartmentID); err != nil {
		return err
	}
	return writeJSON(w, done)
}

func (a *App) updateUser(w http.ResponseWriter, r *http.Request, u *User) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	var in struct {
		FullName, Role, Password string
		DepartmentID             *int64
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if in.Role != "admin" && in.Role != "user" {
		return bad("Role must be admin or user.")
	}
	if id == u.ID && in.Role != "admin" {
		return bad("You can't remove your own administrator role.")
	}
	var hash *string
	if in.Password != "" {
		if err := validPassword(in.Password); err != nil {
			return err
		}
		b, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
		if err != nil {
			return err
		}
		s := string(b)
		hash = &s
	}
	if _, err := a.db.ExecContext(r.Context(), `UPDATE users SET full_name=$2, role=$3, department_id=$4,
		password_hash=COALESCE($5, password_hash) WHERE id=$1`,
		id, strings.TrimSpace(in.FullName), in.Role, in.DepartmentID, hash); err != nil {
		return err
	}
	if hash != nil && id != u.ID { // a reset password signs the user out everywhere
		if _, err := a.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE user_id=$1`, id); err != nil {
			return err
		}
	}
	return writeJSON(w, done)
}

func (a *App) deleteUser(w http.ResponseWriter, r *http.Request, u *User) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	if id == u.ID {
		return bad("You can't delete your own account.")
	}
	if _, err := a.db.ExecContext(r.Context(), `DELETE FROM users WHERE id=$1`, id); err != nil {
		return err
	}
	return writeJSON(w, done)
}

func (a *App) createDepartment(w http.ResponseWriter, r *http.Request, _ *User) error {
	var in struct{ Name string }
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 80 {
		return bad("Enter a department name of up to 80 characters.")
	}
	if _, err := a.db.ExecContext(r.Context(), `INSERT INTO departments(name) VALUES($1)`, in.Name); err != nil {
		return err
	}
	return writeJSON(w, done)
}

func (a *App) deleteDepartment(w http.ResponseWriter, r *http.Request, _ *User) error {
	id, err := pathID(r)
	if err != nil {
		return err
	}
	if _, err := a.db.ExecContext(r.Context(), `DELETE FROM departments WHERE id=$1`, id); err != nil {
		return err
	}
	return writeJSON(w, done)
}
