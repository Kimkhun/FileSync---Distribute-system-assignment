package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const (
	cookieName  = "filesync_session"
	sessionLife = 12 * time.Hour
)

type User struct {
	ID         int64  `json:"id"`
	Username   string `json:"username"`
	FullName   string `json:"fullName"`
	Role       string `json:"role"`
	Department string `json:"department"`
}

func (u *User) Admin() bool { return u.Role == "admin" }

var usernameRe = regexp.MustCompile(`^[a-zA-Z0-9._-]{2,40}$`)

func validUser(username, password, role string) error {
	if !usernameRe.MatchString(username) {
		return bad("Username must be 2–40 letters, digits, dots, dashes or underscores.")
	}
	if err := validPassword(password); err != nil {
		return err
	}
	if role != "admin" && role != "user" {
		return bad("Role must be admin or user.")
	}
	return nil
}

func validPassword(p string) error {
	if len(p) < 8 || len(p) > 72 {
		return bad("Password must be 8–72 characters.")
	}
	return nil
}

// throttle slows down password guessing: 10 failures per key per 5 minutes.
type throttle struct {
	mu    sync.Mutex
	fails map[string][]time.Time
}

func newThrottle() *throttle { return &throttle{fails: map[string][]time.Time{}} }

func (t *throttle) blocked(key string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	cut := time.Now().Add(-5 * time.Minute)
	for k, times := range t.fails {
		for len(times) > 0 && times[0].Before(cut) {
			times = times[1:]
		}
		if len(times) == 0 {
			delete(t.fails, k)
		} else {
			t.fails[k] = times
		}
	}
	return len(t.fails[key]) >= 10
}

func (t *throttle) fail(key string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.fails[key] = append(t.fails[key], time.Now())
}

func hashToken(t string) string {
	h := sha256.Sum256([]byte(t))
	return hex.EncodeToString(h[:])
}

// Compared against when the username is unknown, so both cases take equally long.
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("no such user"), bcrypt.DefaultCost)

func (a *App) login(w http.ResponseWriter, r *http.Request) error {
	var in struct{ Username, Password string }
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	in.Username = strings.ToLower(strings.TrimSpace(in.Username))
	key := r.Header.Get("X-Forwarded-For") + "|" + in.Username
	if a.throttle.blocked(key) {
		return &apiError{429, "Too many failed sign-ins. Wait five minutes and try again."}
	}
	var id int64
	hash := string(dummyHash)
	err := a.db.QueryRowContext(r.Context(), `SELECT id, password_hash FROM users WHERE username=$1`, in.Username).Scan(&id, &hash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(in.Password)) != nil || id == 0 {
		a.throttle.fail(key)
		return &apiError{401, "The username or password is incorrect."}
	}
	token := rand.Text()
	if _, err := a.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE expires_at < now()`); err != nil {
		return err
	}
	if _, err := a.db.ExecContext(r.Context(), `INSERT INTO sessions VALUES($1,$2,$3)`, hashToken(token), id, time.Now().Add(sessionLife)); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: token, Path: "/", HttpOnly: true,
		SameSite: http.SameSiteStrictMode, MaxAge: int(sessionLife.Seconds())})
	u, err := a.session(r.Context(), token)
	if err != nil {
		return err
	}
	return writeJSON(w, u)
}

func (a *App) logout(w http.ResponseWriter, r *http.Request, _ *User) error {
	if c, err := r.Cookie(cookieName); err == nil {
		if _, err := a.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE token_hash=$1`, hashToken(c.Value)); err != nil {
			return err
		}
	}
	http.SetCookie(w, &http.Cookie{Name: cookieName, Path: "/", MaxAge: -1, HttpOnly: true, SameSite: http.SameSiteStrictMode})
	return writeJSON(w, map[string]bool{"ok": true})
}

func (a *App) session(ctx context.Context, token string) (*User, error) {
	u := &User{}
	err := a.db.QueryRowContext(ctx, `SELECT u.id, u.username, u.full_name, u.role, COALESCE(d.name,'')
		FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN departments d ON d.id=u.department_id
		WHERE s.token_hash=$1 AND s.expires_at > now()`, hashToken(token)).
		Scan(&u.ID, &u.Username, &u.FullName, &u.Role, &u.Department)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &apiError{401, "Please sign in."}
	}
	return u, err
}

// access answers what a user may do at a path. Access is granted on the
// top-level folder and inherited by everything inside it.
func (a *App) access(ctx context.Context, u *User, rel string) (read, write bool, err error) {
	if u.Admin() {
		return true, true, nil
	}
	top, _, _ := strings.Cut(rel, "/")
	err = a.db.QueryRowContext(ctx, `SELECT count(*)>0, COALESCE(bool_or(fa.can_write),false)
		FROM folder_access fa JOIN folders f ON f.id=fa.folder_id JOIN users u ON u.id=$1
		WHERE f.path=$2 AND (fa.user_id=u.id OR fa.department_id=u.department_id)`, u.ID, top).Scan(&read, &write)
	return
}

func (a *App) need(ctx context.Context, u *User, rel string, write bool) error {
	r, w, err := a.access(ctx, u, rel)
	if err != nil {
		return err
	}
	if !r {
		return errNotFound
	}
	if write && !w {
		return &apiError{403, "You can open this folder but not change it. Ask an administrator for write access."}
	}
	return nil
}
