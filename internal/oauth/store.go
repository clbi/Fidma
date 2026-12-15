package oauth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Scopes.
const (
	ScopeRead  = "mcp:read"
	ScopeWrite = "mcp:write"
)

// Lifetimes.
const (
	CodeTTL    = time.Minute
	AccessTTL  = time.Hour
	RefreshTTL = 30 * 24 * time.Hour
	// metadataTTL is how long a fetched client ID metadata document is used.
	metadataTTL = time.Hour
)

// Error is an error with an OAuth error code, such as invalid_grant.
type Error struct {
	Code        string
	Description string
}

func (e *Error) Error() string { return e.Code + ": " + e.Description }

func oauthErr(code, format string, args ...any) error {
	return &Error{Code: code, Description: fmt.Sprintf(format, args...)}
}

// ErrNotFound is returned for a grant the user does not have.
var ErrNotFound = errors.New("oauth: not found")

// ErrInvalidToken is returned for an unknown, expired or revoked access token.
var ErrInvalidToken = errors.New("oauth: invalid token")

func randomToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashToken(t string) []byte {
	h := sha256.Sum256([]byte(t))
	return h[:]
}

// NormalizeScope keeps the known scopes in a requested scope string. Write
// includes read. When nothing known is asked for, both are granted; the
// server settings and the user's roles still limit what the client can do.
func NormalizeScope(scope string) string {
	var read, write bool
	for _, s := range strings.Fields(scope) {
		switch s {
		case ScopeRead:
			read = true
		case ScopeWrite:
			read, write = true, true
		}
	}
	if write || !read {
		return ScopeRead + " " + ScopeWrite
	}
	return ScopeRead
}

// ScopeAllowsWrite reports whether scope includes mcp:write.
func ScopeAllowsWrite(scope string) bool { return slices.Contains(strings.Fields(scope), ScopeWrite) }

// PKCEChallenge is the S256 code challenge of verifier.
func PKCEChallenge(verifier string) string {
	h := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(h[:])
}

func validVerifier(v string) bool {
	if len(v) < 43 || len(v) > 128 {
		return false
	}
	for _, r := range v {
		if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || strings.ContainsRune("-._~", r)) {
			return false
		}
	}
	return true
}

// store holds the OAuth tables.
type store struct {
	pool *pgxpool.Pool
	now  func() time.Time
}

func (s store) registerClient(ctx context.Context, allowed Clients, name, clientURI string, redirectURIs []string) (Client, time.Time, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		name = "MCP client"
	}
	if len(name) > 100 {
		name = name[:100]
	}
	if len(redirectURIs) == 0 || len(redirectURIs) > 10 {
		return Client{}, time.Time{}, oauthErr("invalid_redirect_uri", "send 1 to 10 redirect URIs")
	}
	for _, r := range redirectURIs {
		if !ValidRedirectURI(r) {
			return Client{}, time.Time{}, oauthErr("invalid_redirect_uri", "%q is not an allowed redirect URI", r)
		}
		if !allowed.AllowsRedirect(r) {
			return Client{}, time.Time{}, oauthErr("invalid_redirect_uri", "%q does not belong to an allowed MCP client app; an administrator can add it to FIDMA_MCP_CLIENTS", r)
		}
	}
	if !strings.HasPrefix(clientURI, "https://") {
		clientURI = ""
	}
	c := Client{ID: "fdc_" + randomToken(16), Kind: KindDynamic, Name: name, ClientURI: clientURI, RedirectURIs: redirectURIs}
	var created time.Time
	err := s.pool.QueryRow(ctx, `INSERT INTO oauth_clients (id, kind, name, client_uri, redirect_uris) VALUES ($1, $2, $3, $4, $5)
		RETURNING created_at`, c.ID, c.Kind, c.Name, c.ClientURI, c.RedirectURIs).Scan(&created)
	return c, created, err
}

// resolveClient returns the client for id, fetching a metadata document
// (an allowed one only) when it is not cached or is stale.
func (s store) resolveClient(ctx context.Context, httpClient *http.Client, allowed Clients, id string) (Client, error) {
	meta := IsMetadataClientID(id)
	if meta && !allowed.AllowsClientID(id) {
		return Client{}, oauthErr("invalid_client", "this app is not on the list of allowed MCP client apps; an administrator can add it to FIDMA_MCP_CLIENTS")
	}
	var c Client
	var fetched time.Time
	err := s.pool.QueryRow(ctx, `SELECT id, kind, name, client_uri, redirect_uris, fetched_at FROM oauth_clients WHERE id = $1`, id).
		Scan(&c.ID, &c.Kind, &c.Name, &c.ClientURI, &c.RedirectURIs, &fetched)
	found := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return c, err
	}
	if !meta {
		if !found {
			return c, oauthErr("invalid_client", "unknown client")
		}
		return c, nil
	}
	if found && s.now().Sub(fetched) < metadataTTL {
		return c, nil
	}
	c, err = fetchClientMetadata(ctx, httpClient, id)
	if err != nil {
		return c, err
	}
	_, err = s.pool.Exec(ctx, `
		INSERT INTO oauth_clients (id, kind, name, client_uri, redirect_uris) VALUES ($1, 'metadata', $2, $3, $4)
		ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, client_uri = EXCLUDED.client_uri,
			redirect_uris = EXCLUDED.redirect_uris, fetched_at = now()`, id, c.Name, c.ClientURI, c.RedirectURIs)
	return c, err
}

func fetchClientMetadata(ctx context.Context, httpClient *http.Client, id string) (Client, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, id, nil)
	if err != nil {
		return Client{}, oauthErr("invalid_client", "bad client id")
	}
	req.Header.Set("Accept", "application/json")
	res, err := httpClient.Do(req)
	if err != nil {
		return Client{}, oauthErr("invalid_client", "could not fetch the client metadata document: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return Client{}, oauthErr("invalid_client", "the client metadata document answered %s", res.Status)
	}
	var doc struct {
		ClientID     string   `json:"client_id"`
		ClientName   string   `json:"client_name"`
		ClientURI    string   `json:"client_uri"`
		RedirectURIs []string `json:"redirect_uris"`
		AuthMethod   string   `json:"token_endpoint_auth_method"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&doc); err != nil {
		return Client{}, oauthErr("invalid_client", "the client metadata document is not valid JSON")
	}
	switch {
	case doc.ClientID != id:
		return Client{}, oauthErr("invalid_client", "the client metadata document has a different client_id")
	case doc.AuthMethod != "" && doc.AuthMethod != "none":
		return Client{}, oauthErr("invalid_client", "only public clients (token_endpoint_auth_method none) are supported")
	case len(doc.RedirectURIs) == 0:
		return Client{}, oauthErr("invalid_client", "the client metadata document has no redirect_uris")
	}
	for _, r := range doc.RedirectURIs {
		if !ValidRedirectURI(r) {
			return Client{}, oauthErr("invalid_client", "%q is not an allowed redirect URI", r)
		}
	}
	name := strings.TrimSpace(doc.ClientName)
	if name == "" {
		u, _ := url.Parse(id)
		name = u.Host
	}
	if len(name) > 100 {
		name = name[:100]
	}
	if !strings.HasPrefix(doc.ClientURI, "https://") {
		doc.ClientURI = ""
	}
	return Client{ID: id, Kind: KindMetadata, Name: name, ClientURI: doc.ClientURI, RedirectURIs: doc.RedirectURIs}, nil
}

func (s store) createCode(ctx context.Context, c Client, userID uuid.UUID, redirectURI, challenge, scope string) (string, error) {
	code := "fdo_" + randomToken(32)
	if _, err := s.pool.Exec(ctx, `DELETE FROM oauth_codes WHERE expires_at < now()`); err != nil {
		return "", err
	}
	_, err := s.pool.Exec(ctx, `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`, hashToken(code), c.ID, userID, redirectURI, challenge, scope, s.now().Add(CodeTTL))
	return code, err
}

// TokenSet is the token endpoint's answer.
type TokenSet struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
}

func activeUser(ctx context.Context, tx pgx.Tx, userID uuid.UUID) error {
	var disabled *time.Time
	err := tx.QueryRow(ctx, `SELECT disabled_at FROM users WHERE id = $1`, userID).Scan(&disabled)
	if err == nil && disabled != nil {
		err = errors.New("disabled")
	}
	return err
}

// exchangeCode turns an authorization code into tokens. The code is used
// up by the first attempt, even a failed one.
func (s store) exchangeCode(ctx context.Context, code, clientID, redirectURI, verifier string) (TokenSet, error) {
	var userID uuid.UUID
	var storedClient, storedRedirect, challenge, scope string
	var expires time.Time
	err := s.pool.QueryRow(ctx, `DELETE FROM oauth_codes WHERE code_hash = $1
		RETURNING user_id, client_id, redirect_uri, code_challenge, scope, expires_at`, hashToken(code)).
		Scan(&userID, &storedClient, &storedRedirect, &challenge, &scope, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return TokenSet{}, oauthErr("invalid_grant", "unknown or used authorization code")
	}
	if err != nil {
		return TokenSet{}, err
	}
	switch {
	case s.now().After(expires):
		return TokenSet{}, oauthErr("invalid_grant", "the authorization code has expired")
	case storedClient != clientID:
		return TokenSet{}, oauthErr("invalid_grant", "the code was issued to another client")
	case storedRedirect != redirectURI:
		return TokenSet{}, oauthErr("invalid_grant", "redirect_uri does not match the authorization request")
	case !validVerifier(verifier) || subtle.ConstantTimeCompare([]byte(PKCEChallenge(verifier)), []byte(challenge)) != 1:
		return TokenSet{}, oauthErr("invalid_grant", "code_verifier does not match")
	}
	var ts TokenSet
	err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := activeUser(ctx, tx, userID); err != nil {
			return oauthErr("invalid_grant", "the user can no longer sign in")
		}
		refresh := "fdr_" + randomToken(32)
		var grantID uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO oauth_grants (client_id, user_id, scope, refresh_hash, refresh_expires_at)
			VALUES ($1, $2, $3, $4, $5) RETURNING id`, clientID, userID, scope, hashToken(refresh), s.now().Add(RefreshTTL)).Scan(&grantID)
		if err != nil {
			return err
		}
		access, err := s.issueAccess(ctx, tx, grantID)
		if err != nil {
			return err
		}
		ts = TokenSet{AccessToken: access, TokenType: "Bearer", ExpiresIn: int(AccessTTL.Seconds()), RefreshToken: refresh, Scope: scope}
		return nil
	})
	return ts, err
}

func (s store) issueAccess(ctx context.Context, tx pgx.Tx, grantID uuid.UUID) (string, error) {
	if _, err := tx.Exec(ctx, `DELETE FROM oauth_tokens WHERE grant_id = $1 AND expires_at < now()`, grantID); err != nil {
		return "", err
	}
	token := "fda_" + randomToken(32)
	_, err := tx.Exec(ctx, `INSERT INTO oauth_tokens (token_hash, grant_id, expires_at) VALUES ($1, $2, $3)`,
		hashToken(token), grantID, s.now().Add(AccessTTL))
	return token, err
}

// refresh rotates a refresh token and issues a new access token. A
// narrower scope may be asked for.
func (s store) refresh(ctx context.Context, refresh, clientID, scope string) (TokenSet, error) {
	var ts TokenSet
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var grantID, userID uuid.UUID
		var storedClient, granted string
		var expires time.Time
		var revoked *time.Time
		err := tx.QueryRow(ctx, `SELECT id, user_id, client_id, scope, refresh_expires_at, revoked_at FROM oauth_grants
			WHERE refresh_hash = $1 FOR UPDATE`, hashToken(refresh)).Scan(&grantID, &userID, &storedClient, &granted, &expires, &revoked)
		if errors.Is(err, pgx.ErrNoRows) {
			return oauthErr("invalid_grant", "unknown refresh token")
		}
		if err != nil {
			return err
		}
		switch {
		case revoked != nil || s.now().After(expires):
			return oauthErr("invalid_grant", "the refresh token has expired or was revoked")
		case storedClient != clientID:
			return oauthErr("invalid_grant", "the refresh token was issued to another client")
		}
		if err := activeUser(ctx, tx, userID); err != nil {
			return oauthErr("invalid_grant", "the user can no longer sign in")
		}
		if scope != "" {
			n := NormalizeScope(scope)
			if ScopeAllowsWrite(n) && !ScopeAllowsWrite(granted) {
				return oauthErr("invalid_scope", "the scope is wider than the user granted")
			}
			granted = n
		}
		next := "fdr_" + randomToken(32)
		if _, err := tx.Exec(ctx, `UPDATE oauth_grants SET refresh_hash = $2, refresh_expires_at = $3, scope = $4, last_used_at = now()
			WHERE id = $1`, grantID, hashToken(next), s.now().Add(RefreshTTL), granted); err != nil {
			return err
		}
		access, err := s.issueAccess(ctx, tx, grantID)
		if err != nil {
			return err
		}
		ts = TokenSet{AccessToken: access, TokenType: "Bearer", ExpiresIn: int(AccessTTL.Seconds()), RefreshToken: next, Scope: granted}
		return nil
	})
	return ts, err
}

// revokeToken revokes the grant behind a refresh or access token (RFC 7009).
// Unknown tokens are ignored. It returns the grant's user, if any.
func (s store) revokeToken(ctx context.Context, token, clientID string) (uuid.UUID, uuid.UUID, error) {
	h := hashToken(token)
	var grantID, userID uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT g.id, g.user_id FROM oauth_grants g WHERE g.client_id = $2 AND g.revoked_at IS NULL AND (g.refresh_hash = $1
		OR g.id = (SELECT grant_id FROM oauth_tokens WHERE token_hash = $1))`, h, clientID).Scan(&grantID, &userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, uuid.Nil, nil
	}
	if err != nil {
		return uuid.Nil, uuid.Nil, err
	}
	return grantID, userID, s.revokeGrant(ctx, grantID)
}

func (s store) revokeGrant(ctx context.Context, grantID uuid.UUID) error {
	if _, err := s.pool.Exec(ctx, `UPDATE oauth_grants SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, grantID); err != nil {
		return err
	}
	_, err := s.pool.Exec(ctx, `DELETE FROM oauth_tokens WHERE grant_id = $1`, grantID)
	return err
}

// Grant is an app a user has connected.
type Grant struct {
	ID         uuid.UUID `json:"id"`
	ClientID   string    `json:"clientId"`
	ClientName string    `json:"clientName"`
	Scope      string    `json:"scope"`
	CreatedAt  time.Time `json:"createdAt"`
	LastUsedAt time.Time `json:"lastUsedAt"`
}

func (s store) listGrants(ctx context.Context, userID uuid.UUID) ([]Grant, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT g.id, g.client_id, c.name, g.scope, g.created_at,
			GREATEST(g.last_used_at, COALESCE((SELECT max(t.last_used_at) FROM oauth_tokens t WHERE t.grant_id = g.id), g.last_used_at))
		FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
		WHERE g.user_id = $1 AND g.revoked_at IS NULL AND g.refresh_expires_at > now()
		ORDER BY g.created_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Grant])
}

func (s store) revokeUserGrant(ctx context.Context, userID, grantID uuid.UUID) error {
	var id uuid.UUID
	err := s.pool.QueryRow(ctx, `SELECT id FROM oauth_grants WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, grantID, userID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	return s.revokeGrant(ctx, id)
}

// lookupAccess returns the user and scope of an access token.
func (s store) lookupAccess(ctx context.Context, token string) (uuid.UUID, string, error) {
	var userID uuid.UUID
	var scope string
	err := s.pool.QueryRow(ctx, `
		UPDATE oauth_tokens t SET last_used_at = now()
		FROM oauth_grants g
		WHERE t.token_hash = $1 AND t.grant_id = g.id AND t.expires_at > now() AND g.revoked_at IS NULL
		RETURNING g.user_id, g.scope`, hashToken(token)).Scan(&userID, &scope)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, "", ErrInvalidToken
	}
	return userID, scope, err
}

// cleanup removes expired codes and tokens, and dynamic clients that never
// got a grant within a week.
func (s store) cleanup(ctx context.Context) error {
	for _, q := range []string{
		`DELETE FROM oauth_codes WHERE expires_at < now()`,
		`DELETE FROM oauth_tokens WHERE expires_at < now()`,
		`DELETE FROM oauth_grants WHERE refresh_expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'`,
		`DELETE FROM oauth_clients c WHERE c.kind = 'dynamic' AND c.created_at < now() - interval '7 days'
			AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.id)`,
	} {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			return err
		}
	}
	return nil
}
