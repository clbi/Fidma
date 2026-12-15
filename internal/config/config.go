// Package config loads Fidma configuration from environment variables.
//
// Every variable starts with FIDMA_. A few platform conventions are read as
// fallbacks so the binary runs unchanged on hosts that set them: PORT
// (Fly.io, Heroku-style hosts) and DATABASE_URL (Fly Postgres, Supabase
// guides).
package config

import (
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"
)

// Config holds all runtime configuration.
type Config struct {
	// HTTPAddr is the listen address, for example ":8080".
	HTTPAddr string
	// BaseURL is the public URL of the installation, used for links and
	// OIDC redirects.
	BaseURL string
	// DatabaseURL is a PostgreSQL connection string.
	DatabaseURL string
	// DatabaseSchema is the schema that holds Fidma's tables.
	DatabaseSchema string
	// MigrateOnStart applies pending migrations when the server starts.
	MigrateOnStart bool
	// LogLevel is debug, info, warn or error.
	LogLevel slog.Level
	// LogFormat is json or text.
	LogFormat string
	// ShutdownTimeout bounds graceful shutdown.
	ShutdownTimeout time.Duration
	// DevMode enables development helpers. Never enable it in production.
	DevMode bool
}

// SecureCookies reports whether cookies should be marked Secure.
func (c Config) SecureCookies() bool { return strings.HasPrefix(c.BaseURL, "https://") }

// Load reads configuration through getenv, normally os.Getenv.
func Load(getenv func(string) string) (Config, error) {
	return load(getenv)
}

func load(getenv func(string) string) (Config, error) {
	addr := getenv("FIDMA_HTTP_ADDR")
	if addr == "" && getenv("PORT") != "" {
		addr = ":" + getenv("PORT")
	}
	c := Config{
		HTTPAddr:        valueOr(addr, ":8080"),
		BaseURL:         strings.TrimRight(valueOr(getenv("FIDMA_BASE_URL"), "http://localhost:8080"), "/"),
		DatabaseURL:     valueOr(getenv("FIDMA_DATABASE_URL"), getenv("DATABASE_URL")),
		DatabaseSchema:  valueOr(getenv("FIDMA_DATABASE_SCHEMA"), "fidma"),
		LogFormat:       valueOr(getenv("FIDMA_LOG_FORMAT"), "json"),
		ShutdownTimeout: 15 * time.Second,
	}

	var err error
	if c.MigrateOnStart, err = parseBool(getenv("FIDMA_MIGRATE_ON_START"), true); err != nil {
		return c, fmt.Errorf("FIDMA_MIGRATE_ON_START: %w", err)
	}
	if c.DevMode, err = parseBool(getenv("FIDMA_DEV_MODE"), false); err != nil {
		return c, fmt.Errorf("FIDMA_DEV_MODE: %w", err)
	}
	if v := getenv("FIDMA_SHUTDOWN_TIMEOUT"); v != "" {
		if c.ShutdownTimeout, err = time.ParseDuration(v); err != nil || c.ShutdownTimeout <= 0 {
			return c, fmt.Errorf("FIDMA_SHUTDOWN_TIMEOUT must be a positive duration such as 15s")
		}
	}
	if err := c.LogLevel.UnmarshalText([]byte(valueOr(getenv("FIDMA_LOG_LEVEL"), "info"))); err != nil {
		return c, fmt.Errorf("FIDMA_LOG_LEVEL must be debug, info, warn or error")
	}

	if c.DatabaseURL == "" {
		return c, fmt.Errorf("FIDMA_DATABASE_URL is required")
	}
	if c.LogFormat != "json" && c.LogFormat != "text" {
		return c, fmt.Errorf("FIDMA_LOG_FORMAT must be json or text")
	}
	if !strings.HasPrefix(c.BaseURL, "http://") && !strings.HasPrefix(c.BaseURL, "https://") {
		return c, fmt.Errorf("FIDMA_BASE_URL must start with http:// or https://")
	}
	if !ValidIdentifier(c.DatabaseSchema) {
		return c, fmt.Errorf("FIDMA_DATABASE_SCHEMA must contain only lowercase letters, digits and underscores, and start with a letter")
	}
	return c, nil
}

// ValidIdentifier reports whether s is a plain lowercase SQL identifier.
func ValidIdentifier(s string) bool {
	if s == "" || len(s) > 63 {
		return false
	}
	for i, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r == '_':
		case r >= '0' && r <= '9' && i > 0:
		default:
			return false
		}
	}
	return true
}

func valueOr(v, fallback string) string {
	if v = strings.TrimSpace(v); v != "" {
		return v
	}
	return fallback
}

func parseBool(v string, fallback bool) (bool, error) {
	if strings.TrimSpace(v) == "" {
		return fallback, nil
	}
	return strconv.ParseBool(strings.TrimSpace(v))
}
