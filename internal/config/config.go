// Package config locates, loads and validates the local connection config file.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v3"

	"github.com/cornyk/meilisearch-manager/internal/i18n"
)

// EnvConfigPath overrides the config file location.
const EnvConfigPath = "MSM_CONFIG"

// DefaultSSHPort is the jump host port when none is set.
const DefaultSSHPort = 22

// Config is the top-level structure of the config file.
type Config struct {
	Connections []Connection `yaml:"connections"`
}

// Connection describes one Meilisearch server, reached directly or through an
// SSH jump host.
type Connection struct {
	Name          string `yaml:"name"`
	URL           string `yaml:"url"` // as seen from the jump host when SSH is set
	APIKey        string `yaml:"api_key,omitempty"`
	SkipTLSVerify bool   `yaml:"skip_tls_verify,omitempty"`
	ReadOnly      bool   `yaml:"read_only,omitempty"`
	SSH           *SSH   `yaml:"ssh,omitempty"`
}

// Login methods for the jump host. The method follows from the fields that
// are set: password, key_file, or neither (the SSH agent and default keys).
const (
	AuthAgent    = "agent"
	AuthKey      = "key"
	AuthPassword = "password"
)

// SSH describes the jump host.
type SSH struct {
	Host       string `yaml:"host"`
	Port       int    `yaml:"port,omitempty"`
	User       string `yaml:"user"`
	KeyFile    string `yaml:"key_file,omitempty"`
	Passphrase string `yaml:"passphrase,omitempty"`
	Password   string `yaml:"password,omitempty"`
}

// Parse decodes and validates config data and fills in defaults. Unknown
// keys are rejected so that typos (e.g. "hots") are reported instead of
// silently ignored.
func Parse(data []byte) (*Config, error) {
	var cfg Config
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(&cfg); err != nil && !errors.Is(err, io.EOF) {
		return nil, i18n.Errorf("cfg.parse", friendlyYAMLError(err))
	}
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

// validate normalizes every connection and checks that names are unique.
func (cfg *Config) validate() error {
	seen := map[string]bool{}
	for i := range cfg.Connections {
		c := &cfg.Connections[i]
		if err := c.Normalize(); err != nil {
			label := c.Name
			if label == "" {
				label = i18n.T("cfg.nth", i+1)
			}
			return fmt.Errorf("%s: %w", label, err)
		}
		if seen[c.Name] {
			return i18n.Errorf("cfg.dup", c.Name)
		}
		seen[c.Name] = true
	}
	return nil
}

// Load reads and parses the config file at path.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(data)
}

// Find returns the connection with the given name.
func (c *Config) Find(name string) (*Connection, error) {
	for i := range c.Connections {
		if c.Connections[i].Name == name {
			return &c.Connections[i], nil
		}
	}
	return nil, i18n.Errorf("cfg.notfound", name)
}

// Addr returns host:port of the Meilisearch server (80 or 443 when the URL
// has no port).
func (c *Connection) Addr() string {
	u, err := url.Parse(c.URL)
	if err != nil {
		return c.URL
	}
	port := u.Port()
	if port == "" {
		port = "80"
		if u.Scheme == "https" {
			port = "443"
		}
	}
	return joinHostPort(u.Hostname(), port)
}

func joinHostPort(host, port string) string {
	if strings.Contains(host, ":") { // IPv6
		return "[" + host + "]:" + port
	}
	return host + ":" + port
}

// checkURL validates a server URL and returns it without a trailing slash.
// A path is allowed (a reverse proxy may serve Meilisearch under /search).
func checkURL(raw string) (string, error) {
	if raw == "" {
		return "", i18n.Errorf("cfg.nourl")
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.Hostname() == "" ||
		u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(raw, " \t") {
		return "", i18n.Errorf("cfg.badurl", raw)
	}
	if p := u.Port(); p != "" {
		if n, err := strconv.Atoi(p); err != nil || n < 1 || n > 65535 {
			return "", i18n.Errorf("cfg.badurl", raw)
		}
	}
	return strings.TrimRight(raw, "/"), nil
}

var badHost = regexp.MustCompile(`[\s/@]|://`)

func checkHost(h, field string) error {
	if h == "" {
		return i18n.Errorf("cfg.nohost", field)
	}
	if badHost.MatchString(h) || strings.HasPrefix(h, "[") || strings.Count(h, ":") == 1 { // host:port
		return i18n.Errorf("cfg.badhost", field, h)
	}
	return nil
}

func checkPort(p *int, def int, field string) error {
	if *p == 0 {
		*p = def
	}
	if *p < 1 || *p > 65535 {
		return i18n.Errorf("cfg.badport", field, *p)
	}
	return nil
}

// Normalize trims fields, validates them and applies the defaults.
func (c *Connection) Normalize() error {
	c.Name = strings.TrimSpace(c.Name)
	if c.Name == "" {
		return i18n.Errorf("cfg.noname")
	}
	u, err := checkURL(strings.TrimSpace(c.URL))
	if err != nil {
		return err
	}
	c.URL = u
	if strings.ContainsAny(c.APIKey, "\r\n") {
		return i18n.Errorf("cfg.badkey")
	}
	if s := c.SSH; s != nil {
		s.Host = strings.TrimSpace(s.Host)
		s.User = strings.TrimSpace(s.User)
		s.KeyFile = strings.TrimSpace(s.KeyFile)
		if err := checkHost(s.Host, "ssh.host"); err != nil {
			return err
		}
		if err := checkPort(&s.Port, DefaultSSHPort, "ssh.port"); err != nil {
			return err
		}
		if s.User == "" {
			return i18n.Errorf("cfg.nouser")
		}
		if s.Password != "" && s.KeyFile != "" {
			return i18n.Errorf("cfg.authboth")
		}
		if s.Passphrase != "" && s.KeyFile == "" {
			return i18n.Errorf("cfg.passphrasenokey")
		}
	}
	return nil
}

// Auth returns the login method: AuthPassword, AuthKey or AuthAgent.
func (s *SSH) Auth() string {
	switch {
	case s.Password != "":
		return AuthPassword
	case s.KeyFile != "":
		return AuthKey
	}
	return AuthAgent
}

var unknownField = regexp.MustCompile(`^line (\d+): field (\S+) not found in type \S+$`)

// friendlyYAMLError rewrites decoder errors that mention Go types, such as
// "line 5: field hots not found in type config.Connection", into
// "line 5: unknown field hots".
func friendlyYAMLError(err error) error {
	var te *yaml.TypeError
	if !errors.As(err, &te) {
		return err
	}
	msgs := make([]string, 0, len(te.Errors))
	for _, e := range te.Errors {
		if m := unknownField.FindStringSubmatch(e); m != nil {
			e = i18n.T("cfg.unknownfield", m[1], m[2])
		}
		msgs = append(msgs, e)
	}
	return errors.New(strings.Join(msgs, "; "))
}

// Dir returns the directory of the app's files: the config file's directory.
func Dir() (string, error) {
	p, err := DefaultPath()
	if err != nil {
		return "", err
	}
	return filepath.Dir(p), nil
}

// DefaultPath returns $MSM_CONFIG, or <user config dir>/meilisearch-manager/config.yaml.
func DefaultPath() (string, error) {
	if p := os.Getenv(EnvConfigPath); p != "" {
		return p, nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "meilisearch-manager", "config.yaml"), nil
}

// EnsureTemplate writes a commented template (in the current UI language) when
// path does not exist yet, and reports whether it did so.
func EnsureTemplate(path string) (bool, error) {
	if _, err := os.Stat(path); err == nil {
		return false, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return false, err
	}
	if err := os.WriteFile(path, []byte(TemplateFor(i18n.Current())), 0o600); err != nil {
		return false, err
	}
	return true, nil
}
