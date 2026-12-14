// syncd is Server #5: the central service that tells the three storage
// servers what to copy, replicate, delete or synchronise.
package main

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	_ "github.com/lib/pq"
	"golang.org/x/crypto/bcrypt"
	"golang.org/x/term"
)

type App struct {
	db        *sql.DB
	store     *Store
	maxUpload int64
	throttle  *throttle

	// mu serialises everything that changes the storage servers, so a sync
	// never runs while a file is half way through being replicated.
	mu sync.Mutex
}

func main() {
	log.SetFlags(log.LstdFlags)
	if err := run(); err != nil {
		log.Fatal("syncd: ", err)
	}
}

func run() error {
	cfgPath := "syncd.env"
	if p := os.Getenv("SYNCD_CONFIG"); p != "" {
		cfgPath = p
	}
	cfg, err := loadConfig(cfgPath)
	if err != nil {
		return err
	}
	db, err := sql.Open("postgres", cfg["DATABASE_URL"])
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(10)

	store, err := newStore(cfg)
	if err != nil {
		return err
	}
	mb, err := strconv.ParseInt(cfg["MAX_UPLOAD_MB"], 10, 64)
	if err != nil || mb <= 0 {
		return errors.New("MAX_UPLOAD_MB must be a positive number")
	}
	app := &App{db: db, store: store, maxUpload: mb << 20, throttle: newThrottle()}

	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	switch cmd {
	case "serve":
		return app.serve(cfg["LISTEN_ADDR"])
	case "check":
		return app.check()
	case "adduser":
		return app.addUserCLI(os.Args[2:])
	}
	return fmt.Errorf("unknown command %q (use: serve, check, adduser)", cmd)
}

// loadConfig reads KEY=VALUE lines; real environment variables win.
func loadConfig(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("cannot read config: %w", err)
	}
	defer f.Close()
	cfg := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			return nil, fmt.Errorf("%s: bad line %q", path, line)
		}
		cfg[strings.TrimSpace(k)] = strings.TrimSpace(v)
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	for _, k := range []string{
		"LISTEN_ADDR", "DATABASE_URL", "MAIN_HOST", "MAIN_REGION", "STANDBY_HOST", "STANDBY_REGION",
		"ARCHIVE_HOST", "ARCHIVE_REGION", "SSH_USER", "SSH_KEY", "STORAGE_ROOT", "STAGING_DIR", "MAX_UPLOAD_MB",
	} {
		if v := os.Getenv(k); v != "" {
			cfg[k] = v
		}
		if cfg[k] == "" {
			return nil, fmt.Errorf("%s: %s is not set", path, k)
		}
	}
	return cfg, nil
}

func (a *App) serve(addr string) error {
	srv := &http.Server{Addr: addr, Handler: a.routes(), ReadHeaderTimeout: 10 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		c, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		srv.Shutdown(c)
	}()
	log.Printf("sync service listening on %s", addr)
	for _, n := range a.store.nodes {
		log.Printf("  %-8s %s@%s (%s)", n.Label, a.store.user, n.Host, n.Region)
	}
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// check tests every connection this service depends on.
func (a *App) check() error {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	failed := false
	report := func(what string, err error) {
		if err != nil {
			failed = true
			fmt.Printf("[FAIL] %s: %v\n", what, err)
			return
		}
		fmt.Printf("[ OK ] %s\n", what)
	}
	var n int
	report("Server 6 database", a.db.QueryRowContext(ctx, `SELECT count(*) FROM users`).Scan(&n))
	for _, node := range a.store.nodes {
		dir := a.store.data
		if node == a.store.archive {
			dir = a.store.versions
		}
		r := a.store.ssh(ctx, node, "test -w "+quote(a.store.data)+" && test -w "+quote(dir)+" && command -v rsync")
		report(fmt.Sprintf("Server 5 -> %s (%s)", node.Label, node.Host), r.err())
	}
	for _, node := range []*Node{a.store.standby, a.store.archive} {
		r := a.store.ssh(ctx, a.store.main, "ssh -o BatchMode=yes -o ConnectTimeout=8 "+a.store.user+"@"+node.Host+" true")
		report(fmt.Sprintf("Server 2 -> %s (%s)", node.Label, node.Host), r.err())
	}
	if failed {
		return errors.New("some connections are not ready")
	}
	fmt.Println("Everything is connected.")
	return nil
}

func (a *App) addUserCLI(args []string) error {
	fs := flag.NewFlagSet("adduser", flag.ExitOnError)
	username := fs.String("username", "", "login name")
	name := fs.String("name", "", "full name")
	role := fs.String("role", "user", "admin or user")
	fs.Parse(args)
	fmt.Print("Password: ")
	var pw []byte
	var err error
	if fd := int(os.Stdin.Fd()); term.IsTerminal(fd) {
		pw, err = term.ReadPassword(fd)
		fmt.Println()
	} else {
		var line string
		line, err = bufio.NewReader(os.Stdin).ReadString('\n')
		pw = []byte(strings.TrimRight(line, "\r\n"))
	}
	if err != nil {
		return err
	}
	if err := validUser(*username, string(pw), *role); err != nil {
		return err
	}
	hash, err := bcrypt.GenerateFromPassword(pw, bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	_, err = a.db.Exec(`INSERT INTO users(username, full_name, password_hash, role) VALUES($1,$2,$3,$4)`,
		strings.ToLower(*username), *name, string(hash), *role)
	if err != nil {
		return err
	}
	fmt.Printf("Created %s %q\n", *role, *username)
	return nil
}
