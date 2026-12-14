package main

import "testing"

func TestQuote(t *testing.T) {
	if got := quote(`it's; rm -rf /`); got != `'it'\''s; rm -rf /'` {
		t.Fatal(got)
	}
}

func TestValidName(t *testing.T) {
	for _, n := range []string{"Private folder", "ឯកសារ.txt", "it's $HOME `x`.md", "-rf"} {
		if err := validName(n); err != nil {
			t.Errorf("%q rejected: %v", n, err)
		}
	}
	for _, n := range []string{"", ".", "..", "a/b", `a\b`, "a\x00b", "a\nb", " a", "a.", "what?"} {
		if validName(n) == nil {
			t.Errorf("%q accepted", n)
		}
	}
}

func TestManifestAndCompare(t *testing.T) {
	a, err := parseManifest([]byte("d\t4096\t1700000000.12\tDocs\x00f\t5\t1700000000.5\tDocs/a b.txt\x00\x00aaa  ./Docs/a b.txt\x00"))
	if err != nil {
		t.Fatal(err)
	}
	if !a["Docs"].Dir || a["Docs/a b.txt"].Sha256 != "aaa" || a["Docs/a b.txt"].Size != 5 {
		t.Fatalf("%+v", a)
	}
	keys := []string{"main", "standby"}
	if c := compare(keys, map[string]map[string]Entry{"main": a, "standby": a}); !c.Identical || len(c.Rows) != 2 {
		t.Fatalf("%+v", c)
	}
	// Same size, different content must count as a difference.
	b := map[string]Entry{"Docs": a["Docs"], "Docs/a b.txt": {Path: "Docs/a b.txt", Size: 5, Sha256: "bbb"}}
	if c := compare(keys, map[string]map[string]Entry{"main": a, "standby": b}); c.Identical {
		t.Fatal("changed content not detected")
	}
	delete(b, "Docs/a b.txt")
	if c := compare(keys, map[string]map[string]Entry{"main": a, "standby": b}); c.Identical || c.Rows[1].Servers["standby"] != nil {
		t.Fatal("missing file not detected")
	}
}
