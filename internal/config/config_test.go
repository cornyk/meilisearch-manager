package config

import (
	"strings"
	"testing"

	"github.com/cornyk/meilisearch-manager/internal/i18n"
)

func TestParseDefaults(t *testing.T) {
	cfg, err := Parse([]byte(`
connections:
  - name: " local "
    url: " http://127.0.0.1:7700/ "
  - name: prod
    url: https://search.example.com/meili/
    api_key: abc
    read_only: true
    ssh:
      host: jump.example.com
      user: deploy
      key_file: ~/.ssh/id_ed25519
  - name: v6
    url: "http://[::1]:7700"
  - name: plain
    url: http://10.0.0.1
`))
	if err != nil {
		t.Fatal(err)
	}
	local, prod, v6, plain := cfg.Connections[0], cfg.Connections[1], cfg.Connections[2], cfg.Connections[3]
	if local.Name != "local" || local.URL != "http://127.0.0.1:7700" || local.Addr() != "127.0.0.1:7700" || local.SSH != nil || local.ReadOnly {
		t.Errorf("local = %+v", local)
	}
	if prod.URL != "https://search.example.com/meili" || prod.Addr() != "search.example.com:443" || !prod.ReadOnly || prod.SSH.Port != 22 || prod.SSH.Auth() != AuthKey {
		t.Errorf("prod = %+v %+v", prod, prod.SSH)
	}
	if v6.Addr() != "[::1]:7700" || plain.Addr() != "10.0.0.1:80" {
		t.Errorf("v6 = %s, plain = %s", v6.Addr(), plain.Addr())
	}
}

func TestParseErrors(t *testing.T) {
	i18n.Set("zh-CN")
	for src, want := range map[string]string{
		"connections:\n  - {name: a}":                                                                       "缺少 url",
		"connections:\n  - {url: \"http://h\"}":                                                             "第 1 个连接: 缺少 name",
		"connections:\n  - {name: a, url: \"h:7700\"}":                                                      "url 需要是 http://",
		"connections:\n  - {name: a, url: \"ftp://h\"}":                                                     "url 需要是 http://",
		"connections:\n  - {name: a, url: \"http://u:p@h\"}":                                                "不能带用户名",
		"connections:\n  - {name: a, url: \"http://h?x=1\"}":                                                "url 需要是",
		"connections:\n  - {name: a, url: \"http://h:99999\"}":                                              "url 需要是",
		"connections:\n  - {name: a, url: \"http://h\", api_key: \"a\\nb\"}":                                "api_key 不能包含换行",
		"connections:\n  - {name: a, url: \"http://h\", ssh: {host: j}}":                                    "缺少 ssh.user",
		"connections:\n  - {name: a, url: \"http://h\", ssh: {user: u}}":                                    "缺少 ssh.host",
		"connections:\n  - {name: a, url: \"http://h\"}\n  - {name: a, url: \"http://h\"}":                  "连接名称重复",
		"connections:\n  - name: a\n    hots: h":                                                            "第 3 行：未知字段 hots",
		"connections:\n  - {name: a, url: \"http://h\", ssh: {host: j, user: u, pw: x}}":                    "未知字段 pw",
		"connections:\n  - {name: a, url: \"http://h\", ssh: {host: j, user: u, password: p, key_file: k}}": "只能填一个",
		"connections:\n  - {name: a, url: \"http://h\", ssh: {host: j, user: u, passphrase: p}}":            "需要同时填写 ssh.key_file",
	} {
		_, err := Parse([]byte(src))
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: want %q, got %v", src, want, err)
		}
	}
}

func TestTemplatesParse(t *testing.T) {
	for _, lang := range i18n.Languages {
		cfg, err := Parse([]byte(TemplateFor(lang)))
		if err != nil || len(cfg.Connections) != 0 {
			t.Errorf("%s template: %v %+v", lang, err, cfg)
		}
		// The commented examples must be valid once uncommented.
		var lines []string
		for _, l := range strings.Split(TemplateFor(lang), "\n") {
			if strings.HasPrefix(l, "  # ") {
				l = "  " + strings.TrimPrefix(l, "  # ")
			}
			lines = append(lines, l)
		}
		cfg, err = Parse([]byte(strings.Join(lines, "\n")))
		if err != nil || len(cfg.Connections) != 2 || cfg.Connections[1].SSH == nil {
			t.Errorf("%s examples: %v %+v", lang, err, cfg)
		}
	}
}
