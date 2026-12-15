package config

import (
	"log/slog"
	"strings"
	"testing"
	"time"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestLoadDefaults(t *testing.T) {
	c, err := Load(env(map[string]string{"FIDMA_DATABASE_URL": "postgres://x"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != ":8080" || c.BaseURL != "http://localhost:8080" || c.DatabaseSchema != "fidma" {
		t.Errorf("defaults = %+v", c)
	}
	if !c.MigrateOnStart || c.DevMode || c.LogFormat != "json" || c.LogLevel != slog.LevelInfo {
		t.Errorf("defaults = %+v", c)
	}
	if c.ShutdownTimeout != 15*time.Second {
		t.Errorf("shutdown timeout = %v", c.ShutdownTimeout)
	}
	if c.SecureCookies() {
		t.Error("http base URL should not give secure cookies")
	}
}

func TestLoadValues(t *testing.T) {
	c, err := Load(env(map[string]string{
		"FIDMA_HTTP_ADDR":        "127.0.0.1:9000",
		"FIDMA_BASE_URL":         "https://fidma.example.com/",
		"FIDMA_DATABASE_URL":     "postgres://a",
		"FIDMA_DATABASE_SCHEMA":  "design_2",
		"FIDMA_MIGRATE_ON_START": "false",
		"FIDMA_LOG_LEVEL":        "debug",
		"FIDMA_LOG_FORMAT":       "text",
		"FIDMA_SHUTDOWN_TIMEOUT": "3s",
		"FIDMA_DEV_MODE":         "true",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != "127.0.0.1:9000" || c.BaseURL != "https://fidma.example.com" || c.DatabaseSchema != "design_2" {
		t.Errorf("config = %+v", c)
	}
	if c.MigrateOnStart || !c.DevMode || c.LogFormat != "text" || c.LogLevel != slog.LevelDebug || c.ShutdownTimeout != 3*time.Second {
		t.Errorf("config = %+v", c)
	}
	if !c.SecureCookies() {
		t.Error("https base URL should give secure cookies")
	}
}

func TestLoadPlatformFallbacks(t *testing.T) {
	c, err := Load(env(map[string]string{"PORT": "3000", "DATABASE_URL": "postgres://fly"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != ":3000" || c.DatabaseURL != "postgres://fly" {
		t.Errorf("config = %+v", c)
	}
	c, err = load(env(map[string]string{"PORT": "3000", "FIDMA_HTTP_ADDR": ":1", "DATABASE_URL": "a", "FIDMA_DATABASE_URL": "b"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != ":1" || c.DatabaseURL != "b" {
		t.Errorf("FIDMA_ variables should win: %+v", c)
	}
}

func TestLoadErrors(t *testing.T) {
	cases := map[string]map[string]string{
		"FIDMA_DATABASE_URL":     {},
		"FIDMA_LOG_FORMAT":       {"FIDMA_LOG_FORMAT": "xml"},
		"FIDMA_LOG_LEVEL":        {"FIDMA_LOG_LEVEL": "loud"},
		"FIDMA_DATABASE_SCHEMA":  {"FIDMA_DATABASE_SCHEMA": "Bad-Name"},
		"FIDMA_MIGRATE_ON_START": {"FIDMA_MIGRATE_ON_START": "maybe"},
		"FIDMA_SHUTDOWN_TIMEOUT": {"FIDMA_SHUTDOWN_TIMEOUT": "-1s"},
		"FIDMA_BASE_URL":         {"FIDMA_BASE_URL": "fidma.example.com"},
	}
	for want, vars := range cases {
		if want != "FIDMA_DATABASE_URL" {
			vars["FIDMA_DATABASE_URL"] = "postgres://x"
		}
		_, err := load(env(vars))
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: err = %v", want, err)
		}
	}
}

func TestValidIdentifier(t *testing.T) {
	for s, want := range map[string]bool{"fidma": true, "a_1": true, "": false, "1a": false, "A": false, "a-b": false, "a.b": false} {
		if got := ValidIdentifier(s); got != want {
			t.Errorf("ValidIdentifier(%q) = %v", s, got)
		}
	}
}
