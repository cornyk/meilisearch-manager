package i18n

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

var (
	langBlock = regexp.MustCompile(`(?m)^  '?([a-zA-Z-]+)'?: \{\n((?:.|\n)*?)\n  \},?$`)
	keyDef    = regexp.MustCompile(`(?m)^    '([\w.]+)':`)
	keyUse    = regexp.MustCompile(`'([a-z]+\.[a-zA-Z0-9]+)'`)
)

// TestFrontendMessages checks frontend/i18n.js: every language defines the same
// keys, and every key literal used by the UI exists.
func TestFrontendMessages(t *testing.T) {
	root := filepath.Join("..", "..", "frontend")
	src, err := os.ReadFile(filepath.Join(root, "i18n.js"))
	if err != nil {
		t.Fatal(err)
	}
	keys := map[string]map[string]bool{}
	for _, m := range langBlock.FindAllStringSubmatch(string(src), -1) {
		set := map[string]bool{}
		for _, k := range keyDef.FindAllStringSubmatch(m[2], -1) {
			set[k[1]] = true
		}
		keys[m[1]] = set
	}
	for _, lang := range Languages {
		if len(keys[lang]) == 0 {
			t.Fatalf("no messages found for %s in i18n.js", lang)
		}
	}
	base := keys[ZhCN]
	if len(base) < 80 {
		t.Fatalf("only %d keys parsed from i18n.js; is the parser broken?", len(base))
	}
	for _, lang := range Languages {
		for k := range base {
			if !keys[lang][k] {
				t.Errorf("i18n.js: %s is missing %q", lang, k)
			}
		}
		for k := range keys[lang] {
			if !base[k] {
				t.Errorf("i18n.js: %s has extra key %q", lang, k)
			}
		}
	}

	namespaces := map[string]bool{}
	for k := range base {
		namespaces[strings.SplitN(k, ".", 2)[0]] = true
	}
	var missing []string
	for _, f := range []string{"app.js", "views-index.js", "views-server.js", "index.html"} {
		data, err := os.ReadFile(filepath.Join(root, f))
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range keyUse.FindAllStringSubmatch(string(data), -1) {
			k := m[1]
			if namespaces[strings.SplitN(k, ".", 2)[0]] && !base[k] {
				missing = append(missing, f+": "+k)
			}
		}
	}
	sort.Strings(missing)
	for _, m := range missing {
		t.Errorf("unknown UI message key %s", m)
	}
}

// Several menus share one "menu" state. A click on one menu's button is a click
// outside the others, so an outside click may only close its own menu
// (closeMenu('name')), never whatever is open.
func TestMenusCloseOnlyThemselves(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "frontend", "index.html"))
	if err != nil {
		t.Fatal(err)
	}
	html := string(data)
	outside := regexp.MustCompile(`@click\.outside="([^"]*)"`).FindAllStringSubmatch(html, -1)
	if len(outside) == 0 {
		t.Fatal("no menus found; is the parser broken?")
	}
	own := regexp.MustCompile(`^closeMenu\('(\w+)'\)$`)
	for _, m := range outside {
		name := own.FindStringSubmatch(m[1])
		if name == nil {
			t.Errorf("@click.outside=%q closes other menus too; use closeMenu('name')", m[1])
		} else if !strings.Contains(html, "menu === '"+name[1]+"'") {
			t.Errorf("closeMenu(%q): no menu has that name", name[1])
		}
	}
}
