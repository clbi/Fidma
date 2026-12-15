package oauth

import (
	"errors"
	"net"
	"net/url"
	"slices"
	"strings"
)

// Clients is the list of MCP client apps that may ask users for access, as
// URI patterns of their redirect URIs and client ID metadata documents.
// Apps that are not on the list are refused, so nobody can register a
// look-alike app that sends a user's access to their own server.
type Clients struct {
	ClientIDs    []string
	RedirectURIs []string
}

// DefaultClients are the well-known MCP clients (as in ProWiki).
var DefaultClients = Clients{
	ClientIDs: []string{
		"https://claude.ai/oauth/mcp-oauth-client-metadata",
		"https://claude.ai/oauth/claude-code-client-metadata",
		"https://vscode.dev/oauth/client-metadata.json",
		"https://chatgpt.com/oauth/client.json",
		"https://chatgpt.com/oauth/*/client.json",
	},
	RedirectURIs: []string{
		"https://claude.ai/api/mcp/auth_callback",
		"https://vscode.dev/redirect",
		"https://chatgpt.com/connector_platform_oauth_redirect",
		"https://chatgpt.com/connector/oauth/*",
		"cursor://anysphere.cursor-mcp/oauth/callback",
		"https://www.cursor.com/agents/mcp/oauth/callback",
		// Desktop apps receive the code on the user's own computer.
		"http://127.0.0.1:*/*",
		"http://localhost:*/*",
		"http://[::1]:*/*",
	},
}

// With returns the list plus extra patterns: https URLs whose path ends in
// .json or contains "metadata" count as client IDs as well as redirect URIs.
func (c Clients) With(extra []string) Clients {
	out := Clients{ClientIDs: slices.Clone(c.ClientIDs), RedirectURIs: slices.Clone(c.RedirectURIs)}
	for _, p := range extra {
		out.RedirectURIs = append(out.RedirectURIs, p)
		if strings.HasPrefix(p, "https://") {
			out.ClientIDs = append(out.ClientIDs, p)
		}
	}
	return out
}

// AllowsClientID reports whether id is the metadata document URL of an allowed app.
func (c Clients) AllowsClientID(id string) bool {
	return slices.ContainsFunc(c.ClientIDs, func(p string) bool { return MatchURIPattern(p, id) })
}

// AllowsRedirect reports whether uri is a redirect URI of an allowed app.
func (c Clients) AllowsRedirect(uri string) bool {
	return slices.ContainsFunc(c.RedirectURIs, func(p string) bool { return MatchURIPattern(p, uri) })
}

// parsePattern parses a URI pattern, whose port may be *.
func parsePattern(p string) (*url.URL, bool, error) {
	anyPort := false
	if scheme, rest, ok := strings.Cut(p, "://"); ok {
		authority, path, hasPath := strings.Cut(rest, "/")
		if a, found := strings.CutSuffix(authority, ":*"); found {
			anyPort = true
			p = scheme + "://" + a
			if hasPath {
				p += "/" + path
			}
		}
	}
	u, err := url.Parse(p)
	if err != nil {
		return nil, false, err
	}
	if u.Scheme == "" || u.Host == "" || u.User != nil || u.Fragment != "" || strings.Contains(u.Host, "*") {
		return nil, false, errors.New("bad pattern")
	}
	return u, anyPort, nil
}

// MatchURIPattern reports whether raw matches pattern. Scheme and host must
// be equal, the port must be equal unless the pattern's port is *, and each
// path segment must be equal unless the pattern's segment is *. The query
// must be equal. URIs with user info or a fragment never match.
func MatchURIPattern(pattern, raw string) bool {
	p, anyPort, err := parsePattern(pattern)
	if err != nil {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Fragment != "" || u.Opaque != "" {
		return false
	}
	if !strings.EqualFold(p.Scheme, u.Scheme) || !strings.EqualFold(p.Hostname(), u.Hostname()) {
		return false
	}
	if !anyPort && p.Port() != u.Port() {
		return false
	}
	if p.RawQuery != u.RawQuery {
		return false
	}
	ps, us := strings.Split(p.EscapedPath(), "/"), strings.Split(u.EscapedPath(), "/")
	if len(ps) != len(us) {
		return false
	}
	for i := range ps {
		if ps[i] == "*" && us[i] != "." && us[i] != ".." {
			continue
		}
		if ps[i] != us[i] {
			return false
		}
	}
	return true
}

// ValidRedirectURI reports whether u may be registered as a redirect URI:
// https, http on a loopback address (RFC 8252), or a private-use scheme for
// native apps such as cursor://. Fragments are not allowed.
func ValidRedirectURI(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Fragment != "" || u.User != nil || len(raw) > 2000 {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		return u.Host != ""
	case "http":
		return isLoopback(u.Hostname())
	case "", "javascript", "data", "file", "vbscript", "blob", "about", "ftp", "ws", "wss":
		return false
	}
	return true
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// Client is a client that may ask users for access.
type Client struct {
	ID           string
	Kind         string
	Name         string
	ClientURI    string
	RedirectURIs []string
}

// Client kinds.
const (
	KindDynamic  = "dynamic"
	KindMetadata = "metadata"
)

// RedirectAllowed reports whether uri matches one of the client's redirect
// URIs exactly, or, for loopback http URIs, apart from the port (RFC 8252
// section 7.3).
func (c Client) RedirectAllowed(uri string) bool {
	if slices.Contains(c.RedirectURIs, uri) {
		return true
	}
	u, err := url.Parse(uri)
	if err != nil || u.Scheme != "http" || !isLoopback(u.Hostname()) {
		return false
	}
	for _, r := range c.RedirectURIs {
		ru, err := url.Parse(r)
		if err != nil || ru.Scheme != "http" || ru.Hostname() != u.Hostname() {
			continue
		}
		if ru.Path == u.Path && ru.RawQuery == u.RawQuery {
			return true
		}
	}
	return false
}

// IsMetadataClientID reports whether id is a client ID metadata document URL.
func IsMetadataClientID(id string) bool {
	u, err := url.Parse(id)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.Path != "" && u.Path != "/" && u.Fragment == "" && u.User == nil
}
