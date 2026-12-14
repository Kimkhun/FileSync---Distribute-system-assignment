package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Node is one storage server.
type Node struct {
	Key    string `json:"key"`
	Label  string `json:"label"`
	Role   string `json:"role"`
	Host   string `json:"host"`
	Region string `json:"region"`
}

// Step is one instruction and the answer a storage server gave.
type Step struct {
	Server  string `json:"server"` // Node.Key
	Ok      bool   `json:"ok"`
	Action  string `json:"action"`
	Command string `json:"command,omitempty"`
	Output  string `json:"output,omitempty"`
	Ms      int64  `json:"ms"`
}

func (s Step) err() error {
	if s.Ok {
		return nil
	}
	return errors.New(s.Output)
}

func allOk(steps []Step) bool {
	for _, s := range steps {
		if !s.Ok {
			return false
		}
	}
	return true
}

// Store drives the three storage servers with ssh and rsync.
//
//	<root>/data      the live tree, same relative paths on all three servers
//	<root>/versions  server #4 only: <timestamp>/<path> for replaced or removed files
type Store struct {
	main, standby, archive *Node
	nodes                  []*Node
	user                   string
	data, versions         string
	staging                string
	sshOpts                []string
}

func newStore(cfg map[string]string) (*Store, error) {
	if err := os.MkdirAll(cfg["STAGING_DIR"], 0o700); err != nil {
		return nil, err
	}
	s := &Store{
		main:     &Node{"main", "Server 2", "Main", cfg["MAIN_HOST"], cfg["MAIN_REGION"]},
		standby:  &Node{"standby", "Server 3", "Standby", cfg["STANDBY_HOST"], cfg["STANDBY_REGION"]},
		archive:  &Node{"archive", "Server 4", "Archive", cfg["ARCHIVE_HOST"], cfg["ARCHIVE_REGION"]},
		user:     cfg["SSH_USER"],
		data:     path.Join(cfg["STORAGE_ROOT"], "data"),
		versions: path.Join(cfg["STORAGE_ROOT"], "versions"),
		staging:  cfg["STAGING_DIR"],
		sshOpts: []string{
			"-i", cfg["SSH_KEY"],
			"-o", "BatchMode=yes",
			"-o", "ConnectTimeout=5",
			"-o", "ServerAliveInterval=5",
			"-o", "ServerAliveCountMax=2",
			// Reuse one connection per server: the servers are on different continents.
			"-o", "ControlMaster=auto",
			"-o", "ControlPersist=120",
			"-o", "ControlPath=" + path.Join(cfg["STAGING_DIR"], "ssh-%C"),
		},
	}
	s.nodes = []*Node{s.main, s.standby, s.archive}
	return s, nil
}

// quote makes a string safe to place in a remote shell command.
func quote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

func (s *Store) target(n *Node) string { return s.user + "@" + n.Host }

func (s *Store) sshCmd(ctx context.Context, n *Node, script string) *exec.Cmd {
	args := append(append([]string{}, s.sshOpts...), s.target(n), script)
	cmd := exec.CommandContext(ctx, "ssh", args...)
	cmd.WaitDelay = 2 * time.Second
	return cmd
}

func finish(n *Node, cmd *exec.Cmd, shown string) Step {
	start := time.Now()
	out, err := cmd.CombinedOutput()
	text := strings.TrimSpace(string(out))
	if len(text) > 8000 {
		text = text[:8000] + "\n…"
	}
	if err != nil && text == "" {
		text = err.Error()
	}
	return Step{Server: n.Key, Ok: err == nil, Command: shown, Output: strings.ToValidUTF8(text, "?"), Ms: time.Since(start).Milliseconds()}
}

// ssh runs one instruction on one server.
func (s *Store) ssh(ctx context.Context, n *Node, script string) Step {
	return finish(n, s.sshCmd(ctx, n, script), "ssh "+s.target(n)+" "+script)
}

func (s *Store) each(nodes []*Node, f func(*Node) Step) []Step {
	out := make([]Step, len(nodes))
	var wg sync.WaitGroup
	for i, n := range nodes {
		wg.Add(1)
		go func() { defer wg.Done(); out[i] = f(n) }()
	}
	wg.Wait()
	return out
}

// Mkdir creates a folder on servers #2, #3 and #4.
func (s *Store) Mkdir(ctx context.Context, rel string) []Step {
	return s.each(s.nodes, func(n *Node) Step {
		r := s.ssh(ctx, n, "mkdir -p -- "+quote(path.Join(s.data, rel)))
		r.Action = "Create folder"
		return r
	})
}

// Put copies a staged file to server #2, then has server #2 replicate it.
func (s *Store) Put(ctx context.Context, staged, rel string) []Step {
	dest := s.target(s.main) + ":" + path.Join(s.data, rel)
	// -I: always send. Two saves within a second can have equal size and time.
	args := []string{"-rltIs", "--mkpath", "--chmod=D755,F644", "-e", "ssh " + strings.Join(s.sshOpts, " "), staged, dest}
	cmd := exec.CommandContext(ctx, "rsync", args...)
	cmd.WaitDelay = 2 * time.Second
	first := finish(s.main, cmd, "rsync -rltIs --mkpath "+quote(staged)+" "+quote(dest))
	first.Action = "Store file"
	if !first.Ok {
		return []Step{first}
	}
	return append([]Step{first}, s.Replicate(ctx, rel)...)
}

const stampFormat = "2006-01-02_15-04-05.000"

func stamp() string { return time.Now().UTC().Format(stampFormat) }

func (s *Store) keepVersions() string {
	return " --backup --backup-dir=" + quote(path.Join(s.versions, stamp()))
}

// Server #2 uses this for its own connections, so a server that hangs cannot
// block replication forever.
const peerSSH = ` -e 'ssh -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=2'`

// Replicate instructs server #2 to push one path to servers #3 and #4.
// Server #4 moves the copy it already had into versions/ first.
func (s *Store) Replicate(ctx context.Context, rel string) []Step {
	return s.each([]*Node{s.standby, s.archive}, func(n *Node) Step {
		opts, action := "", "Replicate file"
		if n == s.archive {
			opts, action = s.keepVersions(), "Archive file"
		}
		r := s.ssh(ctx, s.main, "cd "+quote(s.data)+" && rsync -aIsR"+peerSSH+opts+" -- "+quote("./"+rel)+" "+s.target(n)+":"+quote(s.data+"/"))
		r.Server, r.Action = n.Key, action
		return r
	})
}

// Remove deletes from server #2 and #3. Server #4 is deliberately not told.
func (s *Store) Remove(ctx context.Context, rel string) []Step {
	steps := make([]Step, 0, 3)
	for _, n := range []*Node{s.main, s.standby} {
		r := s.ssh(ctx, n, "rm -rf -- "+quote(path.Join(s.data, rel)))
		r.Action = "Remove"
		steps = append(steps, r)
		if n == s.main && !r.Ok {
			return steps
		}
	}
	return append(steps, Step{Server: s.archive.Key, Ok: true, Action: "Kept in archive"})
}

// Mirror makes servers #3 and #4 equal to server #2. Files that leave the
// live tree on server #4 are moved to versions/, never destroyed.
func (s *Store) Mirror(ctx context.Context) []Step {
	return s.each([]*Node{s.standby, s.archive}, func(n *Node) Step {
		opts := ""
		if n == s.archive {
			opts = s.keepVersions()
		}
		r := s.ssh(ctx, s.main, "cd "+quote(s.data)+" && rsync -acsi --delete"+peerSSH+opts+" ./ "+s.target(n)+":"+quote(s.data+"/"))
		r.Server, r.Action = n.Key, "Synchronize from Server 2"
		return r
	})
}

// PullMissing copies files that exist only on #3 or #4 back to server #2.
func (s *Store) PullMissing(ctx context.Context) []Step {
	var steps []Step
	for _, n := range []*Node{s.standby, s.archive} {
		r := s.ssh(ctx, s.main, "mkdir -p "+quote(s.data)+" && cd "+quote(s.data)+" && rsync -asi --ignore-existing"+peerSSH+" "+s.target(n)+":"+quote(s.data+"/")+" ./")
		r.Server, r.Action = n.Key, "Copy missing files to Server 2"
		steps = append(steps, r)
	}
	return steps
}

// archived returns where a file lives on server #4; version "" is the live tree.
func (s *Store) archived(rel, version string) string {
	if version == "" {
		return path.Join(s.data, rel)
	}
	return path.Join(s.versions, version, rel)
}

// Restore has server #2 fetch a file from the archive, then replicates it.
func (s *Store) Restore(ctx context.Context, rel, version string) []Step {
	r := s.ssh(ctx, s.main, "rsync -aIs --mkpath"+peerSSH+" -- "+s.target(s.archive)+":"+quote(s.archived(rel, version))+" "+quote(path.Join(s.data, rel)))
	r.Action = "Restore from Server 4"
	if !r.Ok {
		return []Step{r}
	}
	return append([]Step{r}, s.Replicate(ctx, rel)...)
}

// Stream is an open remote file.
type Stream struct {
	io.Reader
	Size int64
	cmd  *exec.Cmd
	stop context.CancelFunc
}

func (f *Stream) Close() error { f.stop(); return f.cmd.Wait() }

func (s *Store) Open(ctx context.Context, n *Node, abs string) (*Stream, error) {
	ctx, cancel := context.WithCancel(ctx)
	q := quote(abs)
	cmd := s.sshCmd(ctx, n, "test -f "+q+" && stat -Lc %s -- "+q+" && cat -- "+q)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err == nil {
		err = cmd.Start()
	}
	if err != nil {
		cancel()
		return nil, err
	}
	br := bufio.NewReaderSize(out, 64<<10)
	line, err := br.ReadString('\n') // the size arrives before the content
	size, perr := strconv.ParseInt(strings.TrimSpace(line), 10, 64)
	if err != nil || perr != nil {
		cancel()
		cmd.Wait()
		return nil, fmt.Errorf("%s: file is not available %s", n.Label, strings.TrimSpace(stderr.String()))
	}
	return &Stream{io.LimitReader(br, size), size, cmd, cancel}, nil
}

// Entry is one file or folder found on a server's disk.
type Entry struct {
	Path   string    `json:"path"`
	Dir    bool      `json:"dir"`
	Size   int64     `json:"size"`
	Mtime  time.Time `json:"mtime"`
	Sha256 string    `json:"sha256,omitempty"`
}

func (s *Store) list(ctx context.Context, n *Node, dir string, hash bool) (map[string]Entry, error) {
	script := "cd " + quote(dir) + ` && find . -mindepth 1 \( -type d -o -type f \) -printf '%y\t%s\t%T@\t%P\0'`
	if hash {
		script += ` && printf '\0' && find . -type f -print0 | xargs -0 -r sha256sum -z --`
	}
	cmd := s.sshCmd(ctx, n, script)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%s: %s", n.Label, strings.TrimSpace(stderr.String()+" "+err.Error()))
	}
	return parseManifest(out)
}

// Manifest lists the live tree of a server with checksums.
func (s *Store) Manifest(ctx context.Context, n *Node) (map[string]Entry, error) {
	return s.list(ctx, n, s.data, true)
}

// parseManifest reads NUL-separated find records, an empty record, then sha256sum -z records.
func parseManifest(out []byte) (map[string]Entry, error) {
	m := map[string]Entry{}
	recs := strings.Split(string(out), "\x00")
	i := 0
	for ; i < len(recs) && recs[i] != ""; i++ {
		f := strings.SplitN(recs[i], "\t", 4)
		if len(f) != 4 {
			return nil, fmt.Errorf("unexpected listing %q", recs[i])
		}
		e := Entry{Path: f[3], Dir: f[0] == "d"}
		sec, _, _ := strings.Cut(f[2], ".")
		t, err := strconv.ParseInt(sec, 10, 64)
		if err != nil {
			return nil, err
		}
		e.Mtime = time.Unix(t, 0).UTC()
		if !e.Dir {
			if e.Size, err = strconv.ParseInt(f[1], 10, 64); err != nil {
				return nil, err
			}
		}
		m[e.Path] = e
	}
	for i++; i < len(recs); i++ {
		hash, name, ok := strings.Cut(recs[i], "  ")
		if !ok {
			continue
		}
		name = strings.TrimPrefix(name, "./")
		if e, ok := m[name]; ok {
			e.Sha256 = hash
			m[name] = e
		}
	}
	return m, nil
}

// Row compares one path across the three servers; nil means "not there".
type Row struct {
	Path    string            `json:"path"`
	Dir     bool              `json:"dir"`
	Same    bool              `json:"same"`
	Servers map[string]*Entry `json:"servers"`
}

type Comparison struct {
	Identical bool              `json:"identical"`
	Rows      []Row             `json:"rows"`
	Errors    map[string]string `json:"errors"`
}

// Compare reads all three disks, live, and lines the results up by path.
func (s *Store) Compare(ctx context.Context) (Comparison, map[string]map[string]Entry) {
	lists := map[string]map[string]Entry{}
	errs := map[string]string{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, n := range s.nodes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			m, err := s.Manifest(ctx, n)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				errs[n.Key] = err.Error()
				return
			}
			lists[n.Key] = m
		}()
	}
	wg.Wait()
	keys := []string{s.main.Key, s.standby.Key, s.archive.Key}
	c := compare(keys, lists)
	c.Errors = errs
	c.Identical = c.Identical && len(errs) == 0
	return c, lists
}

func compare(keys []string, lists map[string]map[string]Entry) Comparison {
	paths := map[string]bool{}
	for _, m := range lists {
		for p := range m {
			paths[p] = true
		}
	}
	sorted := make([]string, 0, len(paths))
	for p := range paths {
		sorted = append(sorted, p)
	}
	sort.Strings(sorted)
	c := Comparison{Identical: true, Rows: []Row{}}
	for _, p := range sorted {
		row := Row{Path: p, Same: true, Servers: map[string]*Entry{}}
		var ref *Entry
		for _, k := range keys {
			m, online := lists[k]
			if !online {
				continue
			}
			e, ok := m[p]
			if !ok {
				row.Servers[k] = nil
				row.Same = false
				continue
			}
			row.Servers[k] = &e
			row.Dir = e.Dir
			if ref == nil {
				ref = &e
			} else if ref.Dir != e.Dir || ref.Sha256 != e.Sha256 {
				row.Same = false
			}
		}
		c.Identical = c.Identical && row.Same
		c.Rows = append(c.Rows, row)
	}
	return c
}

// Version is an older copy kept on server #4.
type Version struct {
	ID    string    `json:"id"` // timestamp folder, "" = live tree on server #4
	Path  string    `json:"path"`
	Size  int64     `json:"size"`
	Mtime time.Time `json:"mtime"`
}

// Versions lists every kept copy, newest first. rel "" means all files.
func (s *Store) Versions(ctx context.Context, rel string) ([]Version, error) {
	m, err := s.list(ctx, s.archive, s.versions, false)
	if err != nil {
		return nil, err
	}
	out := []Version{}
	for p, e := range m {
		id, file, ok := strings.Cut(p, "/")
		if !ok || e.Dir || (rel != "" && file != rel) {
			continue
		}
		out = append(out, Version{id, file, e.Size, e.Mtime})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].ID != out[j].ID {
			return out[i].ID > out[j].ID
		}
		return out[i].Path < out[j].Path
	})
	return out, nil
}

// Health is what the Server Monitor shows for one server.
type Health struct {
	Node
	Online   bool   `json:"online"`
	Hostname string `json:"hostname"`
	Total    int64  `json:"total"`
	Used     int64  `json:"used"`
	Files    int    `json:"files"`
	Folders  int    `json:"folders"`
	Kept     int    `json:"kept"` // old versions, server #4 only
	Ms       int64  `json:"ms"`
	Error    string `json:"error,omitempty"`
}

func (s *Store) Health(ctx context.Context) []Health {
	out := make([]Health, len(s.nodes))
	var wg sync.WaitGroup
	for i, n := range s.nodes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			d, v := quote(s.data), quote(s.versions)
			r := s.ssh(ctx, n, "cd "+d+" && hostname && df -B1 --output=size,used . | tail -n 1"+
				" && find . -type f -printf x | wc -c && find . -mindepth 1 -type d -printf x | wc -c"+
				" && if [ -d "+v+" ]; then find "+v+" -type f -printf x | wc -c; else echo 0; fi")
			h := Health{Node: *n, Ms: r.Ms}
			f := strings.Fields(r.Output)
			if !r.Ok || len(f) != 6 {
				h.Error = r.Output
			} else {
				h.Online, h.Hostname = true, f[0]
				h.Total, _ = strconv.ParseInt(f[1], 10, 64)
				h.Used, _ = strconv.ParseInt(f[2], 10, 64)
				h.Files, _ = strconv.Atoi(f[3])
				h.Folders, _ = strconv.Atoi(f[4])
				h.Kept, _ = strconv.Atoi(f[5])
			}
			out[i] = h
		}()
	}
	wg.Wait()
	return out
}
