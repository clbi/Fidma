// Package oauth is Fidma's OAuth 2.1 authorization server for MCP clients
// (O-06, ADR 0005), ported from ProWiki. It follows the MCP authorization
// specification: protected resource metadata (RFC 9728), authorization
// server metadata (RFC 8414), client ID metadata documents and dynamic
// client registration (RFC 7591), authorization code with PKCE, resource
// indicators (RFC 8707), the issuer in the authorization response (RFC
// 9207) and revocation (RFC 7009). The consent page is part of the web app
// (/oauth/authorize) and uses /api/v1/oauth/authorize.
package oauth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/audit"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/httpx"
)

// Service serves the OAuth endpoints.
type Service struct {
	store   store
	log     *slog.Logger
	baseURL string
	// Enabled is false when the MCP server is off; then no app can connect.
	Enabled bool
	// Write is false when MCP clients may not change files.
	Write bool
	// Clients are the apps allowed to ask for access.
	Clients Clients
	// HTTP fetches client ID metadata documents.
	HTTP *http.Client
}

// New returns the service. allowPrivate lets metadata documents come from
// private addresses (development).
func New(pool *pgxpool.Pool, log *slog.Logger, baseURL string, allowPrivate bool) *Service {
	return &Service{
		store:   store{pool: pool, now: time.Now},
		log:     log,
		baseURL: strings.TrimSuffix(baseURL, "/"),
		Enabled: true,
		Write:   true,
		Clients: DefaultClients,
		HTTP:    outboundClient(allowPrivate),
	}
}

// Router is where the service registers its routes (server.Server).
type Router interface {
	HandleAPI(pattern string, h http.HandlerFunc)
	HandlePublic(pattern string, h http.Handler)
}

// Register adds the service's routes.
func (s *Service) Register(r Router) {
	r.HandleAPI("GET /api/v1/oauth/authorize", s.handleAuthorizeInfo)
	r.HandleAPI("POST /api/v1/oauth/authorize", s.handleAuthorizeDecision)
	r.HandleAPI("GET /api/v1/me/oauth-grants", s.handleListGrants)
	r.HandleAPI("DELETE /api/v1/me/oauth-grants/{grantId}", s.handleRevokeGrant)
	pub := s.public()
	for _, p := range []string{
		"/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp",
		"/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token", "/oauth/revoke",
	} {
		r.HandlePublic(p, pub)
	}
}

// Resource is the MCP server's URL, the resource access tokens are for.
func (s *Service) Resource() string { return s.baseURL + "/mcp" }

// Challenge is the WWW-Authenticate value for a 401 from /mcp, pointing
// clients at the resource metadata so they can sign in. extra is added as
// is, such as error="invalid_token".
func (s *Service) Challenge(extra string) string {
	v := `Bearer resource_metadata="` + s.baseURL + `/.well-known/oauth-protected-resource/mcp", scope="` + ScopeRead + " " + ScopeWrite + `"`
	if extra != "" {
		v += ", " + extra
	}
	return v
}

// Lookup returns the user and scope of an access token.
func (s *Service) Lookup(ctx context.Context, token string) (uuid.UUID, string, error) {
	return s.store.lookupAccess(ctx, token)
}

// Cleanup removes expired codes, tokens and unused clients.
func (s *Service) Cleanup(ctx context.Context) error { return s.store.cleanup(ctx) }

// public serves the endpoints MCP clients call without a session.
func (s *Service) public() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/oauth-protected-resource", s.handleResourceMetadata)
	mux.HandleFunc("GET /.well-known/oauth-protected-resource/mcp", s.handleResourceMetadata)
	mux.HandleFunc("GET /.well-known/oauth-authorization-server", s.handleASMetadata)
	mux.HandleFunc("POST /oauth/register", s.handleRegister)
	mux.HandleFunc("POST /oauth/token", s.handleToken)
	mux.HandleFunc("POST /oauth/revoke", s.handleRevoke)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Browser-based MCP clients call these from other origins. No
		// cookies are involved, so any origin may.
		w.Header().Set("Access-Control-Allow-Origin", "*")
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, MCP-Protocol-Version")
			w.Header().Set("Access-Control-Max-Age", "86400")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func (s *Service) handleResourceMetadata(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"resource":                 s.Resource(),
		"authorization_servers":    []string{s.baseURL},
		"scopes_supported":         []string{ScopeRead, ScopeWrite},
		"bearer_methods_supported": []string{"header"},
		"resource_name":            "Fidma",
	})
}

func (s *Service) handleASMetadata(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"issuer":                                         s.baseURL,
		"authorization_endpoint":                         s.baseURL + "/oauth/authorize",
		"token_endpoint":                                 s.baseURL + "/oauth/token",
		"registration_endpoint":                          s.baseURL + "/oauth/register",
		"revocation_endpoint":                            s.baseURL + "/oauth/revoke",
		"scopes_supported":                               []string{ScopeRead, ScopeWrite},
		"response_types_supported":                       []string{"code"},
		"response_modes_supported":                       []string{"query"},
		"grant_types_supported":                          []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":               []string{"S256"},
		"token_endpoint_auth_methods_supported":          []string{"none"},
		"revocation_endpoint_auth_methods_supported":     []string{"none"},
		"client_id_metadata_document_supported":          true,
		"authorization_response_iss_parameter_supported": true,
	})
}

// oauthError writes an OAuth error response (RFC 6749 section 5.2).
func oauthError(w http.ResponseWriter, status int, code, desc string) {
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, status, map[string]string{"error": code, "error_description": desc})
}

func (s *Service) oauthFail(w http.ResponseWriter, r *http.Request, err error) {
	var oe *Error
	if errors.As(err, &oe) {
		status := http.StatusBadRequest
		if oe.Code == "invalid_client" {
			status = http.StatusUnauthorized
		}
		oauthError(w, status, oe.Code, oe.Description)
		return
	}
	s.log.ErrorContext(r.Context(), "oauth", "error", err)
	oauthError(w, http.StatusInternalServerError, "server_error", "internal server error")
}

func (s *Service) on(w http.ResponseWriter) bool {
	if !s.Enabled {
		oauthError(w, http.StatusForbidden, "access_denied", "an administrator has turned the MCP server off")
	}
	return s.Enabled
}

func (s *Service) handleRegister(w http.ResponseWriter, r *http.Request) {
	if !s.on(w) {
		return
	}
	var req struct {
		RedirectURIs []string `json:"redirect_uris"`
		ClientName   string   `json:"client_name"`
		ClientURI    string   `json:"client_uri"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&req); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_client_metadata", "the body must be a JSON client metadata object")
		return
	}
	c, created, err := s.store.registerClient(r.Context(), s.Clients, req.ClientName, req.ClientURI, req.RedirectURIs)
	if err != nil {
		s.oauthFail(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"client_id":                  c.ID,
		"client_id_issued_at":        created.Unix(),
		"client_name":                c.Name,
		"client_uri":                 c.ClientURI,
		"redirect_uris":              c.RedirectURIs,
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"token_endpoint_auth_method": "none",
	})
}

// formClientID reads client_id from the form, or from HTTP Basic auth.
func formClientID(r *http.Request) string {
	if id := r.PostForm.Get("client_id"); id != "" {
		return id
	}
	if h, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Basic "); ok {
		if b, err := base64.StdEncoding.DecodeString(h); err == nil {
			id, _, _ := strings.Cut(string(b), ":")
			if u, err := url.QueryUnescape(id); err == nil {
				return u
			}
		}
	}
	return ""
}

// resourceOK reports whether an RFC 8707 resource names the MCP server.
func (s *Service) resourceOK(res string) bool {
	if res == "" {
		return true
	}
	got, err := url.Parse(strings.TrimSuffix(res, "/"))
	if err != nil {
		return false
	}
	for _, want := range []string{s.Resource(), s.baseURL} {
		w, _ := url.Parse(want)
		if strings.EqualFold(got.Scheme, w.Scheme) && strings.EqualFold(got.Host, w.Host) && got.Path == w.Path && got.RawQuery == "" {
			return true
		}
	}
	return false
}

func (s *Service) handleToken(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := r.ParseForm(); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_request", "send the parameters as application/x-www-form-urlencoded")
		return
	}
	if !s.on(w) {
		return
	}
	clientID := formClientID(r)
	if clientID == "" {
		oauthError(w, http.StatusUnauthorized, "invalid_client", "client_id is required")
		return
	}
	if !s.resourceOK(r.PostForm.Get("resource")) {
		oauthError(w, http.StatusBadRequest, "invalid_target", "resource must be "+s.Resource())
		return
	}
	var ts TokenSet
	var err error
	switch r.PostForm.Get("grant_type") {
	case "authorization_code":
		ts, err = s.store.exchangeCode(r.Context(), r.PostForm.Get("code"), clientID, r.PostForm.Get("redirect_uri"), r.PostForm.Get("code_verifier"))
	case "refresh_token":
		ts, err = s.store.refresh(r.Context(), r.PostForm.Get("refresh_token"), clientID, r.PostForm.Get("scope"))
	default:
		oauthError(w, http.StatusBadRequest, "unsupported_grant_type", "use authorization_code or refresh_token")
		return
	}
	if err != nil {
		s.oauthFail(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	httpx.WriteJSON(w, http.StatusOK, ts)
}

func (s *Service) handleRevoke(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := r.ParseForm(); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_request", "send the parameters as application/x-www-form-urlencoded")
		return
	}
	grantID, userID, err := s.store.revokeToken(r.Context(), r.PostForm.Get("token"), formClientID(r))
	if err != nil {
		s.oauthFail(w, r, err)
		return
	}
	if grantID != uuid.Nil {
		s.audit(r, userID, "oauth.revoke", grantID.String(), nil)
	}
	w.WriteHeader(http.StatusOK)
}

func (s *Service) audit(r *http.Request, actor uuid.UUID, action, target string, details map[string]any) {
	if err := audit.Record(r.Context(), s.store.pool, r, audit.Entry{Actor: actor, Action: action, TargetType: "oauth", TargetID: target, Details: details}); err != nil {
		s.log.ErrorContext(r.Context(), "audit", "error", err)
	}
}

type authorizeRequest struct {
	Approve             bool   `json:"approve"`
	ClientID            string `json:"client_id"`
	RedirectURI         string `json:"redirect_uri"`
	ResponseType        string `json:"response_type"`
	CodeChallenge       string `json:"code_challenge"`
	CodeChallengeMethod string `json:"code_challenge_method"`
	Scope               string `json:"scope"`
	State               string `json:"state"`
	Resource            string `json:"resource"`
}

type authorizeInfo struct {
	ClientID   string `json:"clientId"`
	ClientName string `json:"clientName"`
	// ClientHost is the domain that vouches for a metadata document client.
	ClientHost   string `json:"clientHost,omitempty"`
	RedirectURI  string `json:"redirectUri"`
	RedirectHost string `json:"redirectHost"`
	Scope        string `json:"scope"`
	Write        bool   `json:"write"`
	// Error is set when the request is invalid but the client and redirect
	// URI are known, so the error can be sent back to the client.
	Error    string `json:"error,omitempty"`
	Redirect string `json:"redirect,omitempty"`

	client Client
}

func redirectWith(uri string, params url.Values) string {
	u, _ := url.Parse(uri)
	q := u.Query()
	for k, v := range params {
		q[k] = v
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func (s *Service) errorRedirect(req authorizeRequest, code, desc string) string {
	v := url.Values{"error": {code}, "error_description": {desc}, "iss": {s.baseURL}}
	if req.State != "" {
		v.Set("state", req.State)
	}
	return redirectWith(req.RedirectURI, v)
}

// checkAuthorize validates an authorization request. Problems with the
// client or redirect URI are shown to the user and never redirected (RFC
// 6749 4.1.2.1).
func (s *Service) checkAuthorize(w http.ResponseWriter, r *http.Request, req *authorizeRequest) (authorizeInfo, bool) {
	if _, ok := auth.Require(w, r); !ok {
		return authorizeInfo{}, false
	}
	if !s.Enabled {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "an administrator has turned the MCP server off")
		return authorizeInfo{}, false
	}
	if req.ClientID == "" {
		httpx.WriteError(w, r, http.StatusBadRequest, httpx.CodeBadRequest, "the app did not send a client_id")
		return authorizeInfo{}, false
	}
	c, err := s.store.resolveClient(r.Context(), s.HTTP, s.Clients, req.ClientID)
	var oe *Error
	if errors.As(err, &oe) {
		httpx.WriteError(w, r, http.StatusBadRequest, httpx.CodeBadRequest, oe.Description)
		return authorizeInfo{}, false
	}
	if err != nil {
		s.log.ErrorContext(r.Context(), "oauth client", "error", err)
		httpx.WriteInternal(w, r)
		return authorizeInfo{}, false
	}
	if req.RedirectURI == "" && len(c.RedirectURIs) == 1 {
		req.RedirectURI = c.RedirectURIs[0]
	}
	if !c.RedirectAllowed(req.RedirectURI) {
		httpx.WriteError(w, r, http.StatusBadRequest, httpx.CodeBadRequest, "the app sent a redirect URI it has not registered")
		return authorizeInfo{}, false
	}
	if !s.Clients.AllowsRedirect(req.RedirectURI) {
		httpx.WriteError(w, r, http.StatusBadRequest, httpx.CodeBadRequest, "this app's redirect URI is not on the list of allowed MCP client apps; an administrator can add it to FIDMA_MCP_CLIENTS")
		return authorizeInfo{}, false
	}
	info := authorizeInfo{ClientID: c.ID, ClientName: c.Name, RedirectURI: req.RedirectURI, client: c}
	if c.Kind == KindMetadata {
		u, _ := url.Parse(c.ID)
		info.ClientHost = u.Hostname()
	}
	if u, err := url.Parse(req.RedirectURI); err == nil {
		info.RedirectHost = u.Host
		if u.Host == "" {
			info.RedirectHost = u.Scheme + ":"
		}
	}
	info.Scope = NormalizeScope(req.Scope)
	info.Write = s.Write && ScopeAllowsWrite(info.Scope)
	switch {
	case req.ResponseType != "code":
		info.Error, info.Redirect = "The app asked for an unsupported response type.", s.errorRedirect(*req, "unsupported_response_type", "use response_type=code")
	case req.CodeChallenge == "" || req.CodeChallengeMethod != "S256":
		info.Error, info.Redirect = "The app did not use PKCE with S256.", s.errorRedirect(*req, "invalid_request", "PKCE with code_challenge_method=S256 is required")
	case len(req.CodeChallenge) < 43 || len(req.CodeChallenge) > 128:
		info.Error, info.Redirect = "The app sent an invalid code challenge.", s.errorRedirect(*req, "invalid_request", "invalid code_challenge")
	case !s.resourceOK(req.Resource):
		info.Error, info.Redirect = "The app asked for access to another server.", s.errorRedirect(*req, "invalid_target", "resource must be "+s.Resource())
	}
	return info, true
}

func (s *Service) handleAuthorizeInfo(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	req := authorizeRequest{ClientID: q.Get("client_id"), RedirectURI: q.Get("redirect_uri"), ResponseType: q.Get("response_type"),
		CodeChallenge: q.Get("code_challenge"), CodeChallengeMethod: q.Get("code_challenge_method"), Scope: q.Get("scope"),
		State: q.Get("state"), Resource: q.Get("resource")}
	if info, ok := s.checkAuthorize(w, r, &req); ok {
		httpx.WriteJSON(w, http.StatusOK, info)
	}
}

func (s *Service) handleAuthorizeDecision(w http.ResponseWriter, r *http.Request) {
	var req authorizeRequest
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	info, ok := s.checkAuthorize(w, r, &req)
	if !ok {
		return
	}
	if info.Error != "" {
		httpx.WriteJSON(w, http.StatusOK, map[string]string{"redirect": info.Redirect})
		return
	}
	if !req.Approve {
		httpx.WriteJSON(w, http.StatusOK, map[string]string{"redirect": s.errorRedirect(req, "access_denied", "the user declined")})
		return
	}
	p, _ := auth.PrincipalFrom(r.Context())
	code, err := s.store.createCode(r.Context(), info.client, p.User.ID, req.RedirectURI, req.CodeChallenge, info.Scope)
	if err != nil {
		s.log.ErrorContext(r.Context(), "oauth code", "error", err)
		httpx.WriteInternal(w, r)
		return
	}
	s.audit(r, p.User.ID, "oauth.authorize", info.client.ID, map[string]any{"client": info.client.Name, "scope": info.Scope})
	v := url.Values{"code": {code}, "iss": {s.baseURL}}
	if req.State != "" {
		v.Set("state", req.State)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"redirect": redirectWith(req.RedirectURI, v)})
}

func (s *Service) handleListGrants(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.Require(w, r)
	if !ok {
		return
	}
	grants, err := s.store.listGrants(r.Context(), p.User.ID)
	if err != nil {
		s.log.ErrorContext(r.Context(), "list grants", "error", err)
		httpx.WriteInternal(w, r)
		return
	}
	if grants == nil {
		grants = []Grant{}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"grants": grants})
}

func (s *Service) handleRevokeGrant(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.Require(w, r)
	if !ok {
		return
	}
	id, err := uuid.Parse(r.PathValue("grantId"))
	if err == nil {
		err = s.store.revokeUserGrant(r.Context(), p.User.ID, id)
	} else {
		err = ErrNotFound
	}
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such connected app")
	case err != nil:
		s.log.ErrorContext(r.Context(), "revoke grant", "error", err)
		httpx.WriteInternal(w, r)
	default:
		s.audit(r, p.User.ID, "oauth.revoke", id.String(), nil)
		w.WriteHeader(http.StatusNoContent)
	}
}
