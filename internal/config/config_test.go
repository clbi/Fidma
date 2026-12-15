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

func TestLoadAuth(t *testing.T) {
	base := map[string]string{"FIDMA_DATABASE_URL": "postgres://x"}
	c, err := Load(env(base))
	if err != nil {
		t.Fatal(err)
	}
	if !c.LocalAccounts || len(c.OIDCProviders) != 0 || c.SessionTTL != 7*24*time.Hour {
		t.Errorf("auth defaults = %+v", c)
	}

	vars := map[string]string{
		"FIDMA_DATABASE_URL":             "postgres://x",
		"FIDMA_OIDC_PROVIDERS":           "entra, kc",
		"FIDMA_OIDC_ENTRA_TENANT_ID":     "tid",
		"FIDMA_OIDC_ENTRA_CLIENT_ID":     "a",
		"FIDMA_OIDC_ENTRA_CLIENT_SECRET": "b",
		"FIDMA_OIDC_KC_TYPE":             "keycloak",
		"FIDMA_OIDC_KC_ISSUER":           "https://kc.example.com/realms/x/",
		"FIDMA_OIDC_KC_CLIENT_ID":        "c",
		"FIDMA_OIDC_KC_CLIENT_SECRET":    "d",
		"FIDMA_OIDC_KC_SCOPES":           "openid,email",
		"FIDMA_BOOTSTRAP_ADMIN_EMAIL":    "admin@example.com",
		"FIDMA_SESSION_TTL":              "8h",
	}
	c, err = Load(env(vars))
	if err != nil {
		t.Fatal(err)
	}
	if c.LocalAccounts {
		t.Error("local accounts should default to off with providers")
	}
	if len(c.OIDCProviders) != 2 {
		t.Fatalf("providers = %+v", c.OIDCProviders)
	}
	e, k := c.OIDCProviders[0], c.OIDCProviders[1]
	if e.Issuer != "https://login.microsoftonline.com/tid/v2.0" || e.Name != "Microsoft" || !e.TrustEmail {
		t.Errorf("entra = %+v", e)
	}
	if k.Issuer != "https://kc.example.com/realms/x" || k.Name != "Keycloak" || k.TrustEmail || strings.Join(k.Scopes, " ") != "openid email" {
		t.Errorf("keycloak = %+v", k)
	}
	if c.BootstrapAdminEmail != "admin@example.com" || c.SessionTTL != 8*time.Hour {
		t.Errorf("config = %+v", c)
	}

	for _, bad := range []map[string]string{
		{"FIDMA_OIDC_PROVIDERS": "x", "FIDMA_OIDC_X_TYPE": "saml"},
		{"FIDMA_OIDC_PROVIDERS": "generic", "FIDMA_OIDC_GENERIC_ISSUER": "https://a"},
		{"FIDMA_OIDC_PROVIDERS": "entra", "FIDMA_OIDC_ENTRA_CLIENT_ID": "a", "FIDMA_OIDC_ENTRA_CLIENT_SECRET": "b"},
		{"FIDMA_OIDC_PROVIDERS": "Bad-Id"},
		{"FIDMA_SESSION_TTL": "1s"},
		{"FIDMA_BOOTSTRAP_ADMIN_EMAIL": "nobody"},
	} {
		bad["FIDMA_DATABASE_URL"] = "postgres://x"
		if _, err := Load(env(bad)); err == nil {
			t.Errorf("%v: no error", bad)
		}
	}
}

func TestLoadAssets(t *testing.T) {
	c, err := Load(env(map[string]string{"FIDMA_DATABASE_URL": "x"}))
	if err != nil || c.AssetStorage != "db" || c.MaxImageBytes != 20<<20 || c.MaxFontBytes != 10<<20 {
		t.Fatalf("defaults: %+v %v", c, err)
	}
	c, err = Load(env(map[string]string{"FIDMA_DATABASE_URL": "x", "FIDMA_S3_BUCKET": "b", "FIDMA_S3_ENDPOINT": "https://s3", "FIDMA_S3_ACCESS_KEY_ID": "k",
		"FIDMA_S3_SECRET_ACCESS_KEY": "s", "FIDMA_S3_PATH_STYLE": "true", "FIDMA_MAX_IMAGE_MB": "5"}))
	if err != nil || c.AssetStorage != "s3" || !c.S3.PathStyle || c.MaxImageBytes != 5<<20 {
		t.Fatalf("s3: %+v %v", c, err)
	}
	for _, bad := range []map[string]string{
		{"FIDMA_ASSET_STORAGE": "s3"},
		{"FIDMA_ASSET_STORAGE": "ftp"},
		{"FIDMA_S3_BUCKET": "b"},
		{"FIDMA_MAX_FONT_MB": "0"},
	} {
		bad["FIDMA_DATABASE_URL"] = "x"
		if _, err := Load(env(bad)); err == nil {
			t.Errorf("%v: no error", bad)
		}
	}
}

func TestLoadBackup(t *testing.T) {
	c, err := Load(env(map[string]string{"FIDMA_DATABASE_URL": "x"}))
	if err != nil || c.Backup.Target != "" || c.Backup.Hour != 2 || c.Backup.Keep != 7 {
		t.Fatalf("defaults: %+v %v", c.Backup, err)
	}
	c, err = Load(env(map[string]string{"FIDMA_DATABASE_URL": "x", "FIDMA_BACKUP_TARGET": "folder", "FIDMA_BACKUP_DIR": "/backups",
		"FIDMA_BACKUP_PASSPHRASE": "correct horse battery", "FIDMA_BACKUP_HOUR": "23", "FIDMA_BACKUP_KEEP": "30"}))
	if err != nil || c.Backup.Dir != "/backups" || c.Backup.Hour != 23 || c.Backup.Keep != 30 {
		t.Fatalf("folder: %+v %v", c.Backup, err)
	}
	for _, bad := range []map[string]string{
		{"FIDMA_BACKUP_TARGET": "folder", "FIDMA_BACKUP_PASSPHRASE": "correct horse battery"},
		{"FIDMA_BACKUP_TARGET": "folder", "FIDMA_BACKUP_DIR": "/b", "FIDMA_BACKUP_PASSPHRASE": "short"},
		{"FIDMA_BACKUP_TARGET": "s3", "FIDMA_BACKUP_PASSPHRASE": "correct horse battery"},
		{"FIDMA_BACKUP_TARGET": "ftp"},
		{"FIDMA_BACKUP_HOUR": "24"},
		{"FIDMA_BACKUP_KEEP": "0"},
	} {
		bad["FIDMA_DATABASE_URL"] = "x"
		if _, err := Load(env(bad)); err == nil {
			t.Errorf("%v: no error", bad)
		}
	}
}

func TestLoadSMTP(t *testing.T) {
	c, err := Load(env(map[string]string{"FIDMA_DATABASE_URL": "x"}))
	if err != nil || c.SMTP.Host != "" || c.SMTP.Port != 587 || c.SMTP.TLS != "starttls" {
		t.Fatalf("defaults: %+v %v", c.SMTP, err)
	}
	c, err = Load(env(map[string]string{"FIDMA_DATABASE_URL": "x", "FIDMA_SMTP_HOST": "mail.example.com", "FIDMA_SMTP_PORT": "465",
		"FIDMA_SMTP_TLS": "TLS", "FIDMA_SMTP_FROM": "Fidma <f@example.com>", "FIDMA_SMTP_USERNAME": "u", "FIDMA_SMTP_PASSWORD": "p"}))
	if err != nil || c.SMTP.Host != "mail.example.com" || c.SMTP.Port != 465 || c.SMTP.TLS != "tls" || c.SMTP.Username != "u" {
		t.Fatalf("set: %+v %v", c.SMTP, err)
	}
	for _, bad := range []map[string]string{
		{"FIDMA_SMTP_HOST": "mail.example.com"},
		{"FIDMA_SMTP_PORT": "0"},
		{"FIDMA_SMTP_TLS": "ssl3"},
	} {
		bad["FIDMA_DATABASE_URL"] = "x"
		if _, err := Load(env(bad)); err == nil {
			t.Errorf("%v: no error", bad)
		}
	}
}
