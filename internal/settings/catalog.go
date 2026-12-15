package settings

import "strings"

// Field is one setting, named by its environment variable.
type Field struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Help    string   `json:"help,omitempty"`
	Kind    string   `json:"kind"` // text, number, bool, select or list
	Options []string `json:"options,omitempty"`
	Default string   `json:"default,omitempty"`
	Secret  bool     `json:"secret"`
}

// Section groups fields on the settings page.
type Section struct {
	ID          string  `json:"id"`
	Title       string  `json:"title"`
	Description string  `json:"description,omitempty"`
	Fields      []Field `json:"fields"`
}

// Sections are the settings admins can change in the app. Settings that
// must be known before the database is reachable (the database URL, the
// listen address, the public URL, FIDMA_SECRET_KEY itself, the bootstrap
// admin, logging, dev mode) stay environment variables only.
var Sections = []Section{
	{ID: "email", Title: "Email", Description: "Outgoing email for notifications. Leave the server empty to send no email.", Fields: []Field{
		{Key: "FIDMA_SMTP_HOST", Label: "SMTP server", Kind: "text", Help: "Host name only, such as smtp.example.com"},
		{Key: "FIDMA_SMTP_PORT", Label: "Port", Kind: "number", Default: "587"},
		{Key: "FIDMA_SMTP_TLS", Label: "Encryption", Kind: "select", Options: []string{"starttls", "tls", "none"}, Default: "starttls",
			Help: "tls usually goes with port 465"},
		{Key: "FIDMA_SMTP_USERNAME", Label: "User name", Kind: "text"},
		{Key: "FIDMA_SMTP_PASSWORD", Label: "Password", Kind: "text", Secret: true},
		{Key: "FIDMA_SMTP_FROM", Label: "Sender", Kind: "text", Help: "Such as Fidma <fidma@example.com>"},
	}},
	{ID: "ai", Title: "AI assistant and MCP", Description: "The in-app assistant and the MCP server that AI apps connect to.", Fields: []Field{
		{Key: "FIDMA_AI_PROVIDER", Label: "Assistant provider", Kind: "select", Options: []string{"", "anthropic", "openai"},
			Help: "Empty turns the assistant off. openai means any OpenAI-compatible server."},
		{Key: "FIDMA_AI_MODEL", Label: "Model", Kind: "text", Help: "Such as claude-sonnet-5-5"},
		{Key: "FIDMA_AI_API_KEY", Label: "API key", Kind: "text", Secret: true},
		{Key: "FIDMA_AI_BASE_URL", Label: "API address", Kind: "text", Help: "Only for gateways, Azure OpenAI or local servers"},
		{Key: "FIDMA_MCP_ENABLED", Label: "MCP server", Kind: "bool", Default: "true", Help: "Lets AI apps such as Claude connect at /mcp"},
		{Key: "FIDMA_MCP_WRITE", Label: "MCP clients may change files", Kind: "bool", Default: "true"},
		{Key: "FIDMA_MCP_CLIENTS", Label: "Extra MCP client apps", Kind: "list",
			Help: "Redirect URIs or client metadata URLs, comma separated. A port of * matches any port."},
	}},
	{ID: "backup", Title: "Backups", Description: "Encrypted daily backups of the database and all images and fonts.", Fields: []Field{
		{Key: "FIDMA_BACKUP_TARGET", Label: "Where to", Kind: "select", Options: []string{"", "folder", "s3"},
			Help: "Empty turns scheduled backups off. s3 uses the bucket under Storage."},
		{Key: "FIDMA_BACKUP_DIR", Label: "Folder", Kind: "text", Help: "A folder on the server, for the folder target"},
		{Key: "FIDMA_BACKUP_PASSPHRASE", Label: "Passphrase", Kind: "text", Secret: true,
			Help: "At least 16 characters. Keep a copy elsewhere: restoring needs it."},
		{Key: "FIDMA_BACKUP_HOUR", Label: "Hour (UTC)", Kind: "number", Default: "2"},
		{Key: "FIDMA_BACKUP_KEEP", Label: "Backups to keep", Kind: "number", Default: "7"},
	}},
	{ID: "storage", Title: "Storage", Description: "Where new images and fonts go, and how large they may be.", Fields: []Field{
		{Key: "FIDMA_ASSET_STORAGE", Label: "New files go to", Kind: "select", Options: []string{"", "db", "s3"}, Default: "automatic",
			Help: "Empty means the database, or the bucket when one is set"},
		{Key: "FIDMA_S3_ENDPOINT", Label: "S3 endpoint", Kind: "text", Help: "Such as https://s3.eu-north-1.amazonaws.com"},
		{Key: "FIDMA_S3_REGION", Label: "S3 region", Kind: "text"},
		{Key: "FIDMA_S3_BUCKET", Label: "S3 bucket", Kind: "text"},
		{Key: "FIDMA_S3_ACCESS_KEY_ID", Label: "S3 access key id", Kind: "text"},
		{Key: "FIDMA_S3_SECRET_ACCESS_KEY", Label: "S3 secret access key", Kind: "text", Secret: true},
		{Key: "FIDMA_S3_PATH_STYLE", Label: "Path-style URLs", Kind: "bool", Default: "false", Help: "Usually needed for MinIO and Ceph"},
		{Key: "FIDMA_S3_PREFIX", Label: "Key prefix", Kind: "text"},
		{Key: "FIDMA_MAX_IMAGE_MB", Label: "Largest image (MB)", Kind: "number", Default: "20"},
		{Key: "FIDMA_MAX_FONT_MB", Label: "Largest font (MB)", Kind: "number", Default: "10"},
	}},
	{ID: "signin", Title: "Sign-in", Description: "How people sign in. Fidma refuses a change that leaves no way to sign in.", Fields: []Field{
		{Key: "FIDMA_LOCAL_ACCOUNTS", Label: "Email and password", Kind: "bool", Help: "On by default when no identity provider is set"},
		{Key: "FIDMA_SESSION_TTL", Label: "Session length", Kind: "text", Default: "168h", Help: "How long a session lasts without activity, such as 168h"},
		{Key: "FIDMA_OIDC_PROVIDERS", Label: "Identity providers", Kind: "list",
			Help: "Short ids, comma separated, such as entra. Each one gets its own fields below."},
	}},
}

// ProviderFields are the fields of each identity provider; the key of one
// is FIDMA_OIDC_<ID>_<Key>.
var ProviderFields = []Field{
	{Key: "TYPE", Label: "Type", Kind: "select", Options: []string{"", "entra", "keycloak", "generic"}, Help: "Empty uses the id as the type"},
	{Key: "NAME", Label: "Name on the sign-in page", Kind: "text"},
	{Key: "TENANT_ID", Label: "Tenant id (Entra)", Kind: "text"},
	{Key: "ISSUER", Label: "Issuer URL", Kind: "text", Help: "Not needed for Entra when the tenant id is set"},
	{Key: "CLIENT_ID", Label: "Client id", Kind: "text"},
	{Key: "CLIENT_SECRET", Label: "Client secret", Kind: "text", Secret: true},
	{Key: "SCOPES", Label: "Scopes", Kind: "text", Default: "openid email profile"},
	{Key: "TRUST_EMAIL", Label: "Trust email without email_verified", Kind: "bool", Help: "On by default for Entra"},
}

const providerPrefix = "FIDMA_OIDC_"

// lookup returns the field of key, or false when the app may not set it.
func lookup(key string) (Field, bool) {
	for _, s := range Sections {
		for _, f := range s.Fields {
			if f.Key == key {
				return f, true
			}
		}
	}
	if rest, ok := strings.CutPrefix(key, providerPrefix); ok {
		for _, f := range ProviderFields {
			if id, ok := strings.CutSuffix(rest, "_"+f.Key); ok && validProviderID(id) {
				f.Key = key
				return f, true
			}
		}
	}
	return Field{}, false
}

func validProviderID(id string) bool {
	if id == "" || len(id) > 30 || id[0] < 'A' || id[0] > 'Z' {
		return false
	}
	for _, r := range id {
		if (r < 'A' || r > 'Z') && (r < '0' || r > '9') && r != '_' {
			return false
		}
	}
	return true
}
