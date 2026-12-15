package oauth

import "testing"

func TestClients(t *testing.T) {
	c := DefaultClients.With([]string{"https://app.example.com/cb/*"})
	for uri, want := range map[string]bool{
		"https://claude.ai/api/mcp/auth_callback":   true,
		"https://claude.ai/api/mcp/auth_callback/x": false,
		"http://127.0.0.1:53111/callback":           true,
		"http://127.0.0.1:53111/a/b":                false,
		"http://evil.example/callback":              false,
		"https://app.example.com/cb/one":            true,
		"https://app.example.com/cb/../x":           false,
		"https://claude.ai/api/mcp/auth_callback#f": false,
	} {
		if got := c.AllowsRedirect(uri); got != want {
			t.Errorf("AllowsRedirect(%q) = %v", uri, got)
		}
	}
	if !c.AllowsClientID("https://claude.ai/oauth/mcp-oauth-client-metadata") || c.AllowsClientID("https://evil.example/meta") {
		t.Error("client ids")
	}
	if NormalizeScope("offline_access") != "mcp:read mcp:write" || NormalizeScope("mcp:read") != "mcp:read" {
		t.Error("scopes")
	}
	if !ValidRedirectURI("cursor://anysphere.cursor-mcp/oauth/callback") || ValidRedirectURI("javascript:alert(1)") || ValidRedirectURI("http://example.com/cb") {
		t.Error("redirect uris")
	}
}
