// Package assets stores images and fonts. Content is addressed by its
// SHA-256, so an image pasted into many files is stored once. The bytes
// live in Postgres (the db backend, the default) or in an S3-compatible
// bucket, as in ProWiki ADR 0009; each asset records its backend and is
// always read from it. Images belong to files, fonts to teams, and both
// are only served through Fidma, after a permission check.
package assets

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/clbi/fidma/internal/db/dbq"
)

// Backend names.
const (
	BackendDB = "db"
	BackendS3 = "s3"
)

// Store holds asset content by key (the hex SHA-256).
type Store interface {
	// Put stores data. tx is the transaction recording the asset, for
	// backends that live in the database.
	Put(ctx context.Context, tx dbq.DBTX, key, contentType string, data []byte) error
	Get(ctx context.Context, db dbq.DBTX, key string) ([]byte, error)
	Delete(ctx context.Context, tx dbq.DBTX, key string) error
}

// ErrNotFound is returned for content a backend does not have.
var ErrNotFound = errors.New("asset content not found")

// dbStore keeps content in the asset_blobs table.
type dbStore struct{}

func (dbStore) Put(ctx context.Context, tx dbq.DBTX, key, _ string, data []byte) error {
	return dbq.New(tx).PutAssetBlob(ctx, dbq.PutAssetBlobParams{Hash: key, Data: data})
}

func (dbStore) Get(ctx context.Context, db dbq.DBTX, key string) ([]byte, error) {
	b, err := dbq.New(db).GetAssetBlob(ctx, key)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return b, err
}

func (dbStore) Delete(ctx context.Context, tx dbq.DBTX, key string) error {
	return dbq.New(tx).DeleteAssetBlob(ctx, key)
}

// s3Store adapts the S3 client.
type s3Store struct{ c *S3 }

func (s s3Store) Put(ctx context.Context, _ dbq.DBTX, key, contentType string, data []byte) error {
	return s.c.Put(ctx, key, contentType, data)
}

func (s s3Store) Get(ctx context.Context, _ dbq.DBTX, key string) ([]byte, error) {
	return s.c.Get(ctx, key)
}

func (s s3Store) Delete(ctx context.Context, _ dbq.DBTX, key string) error {
	return s.c.Delete(ctx, key)
}

// Stores are the configured backends and the one new assets go to.
type Stores struct {
	Default string
	byName  map[string]Store
}

// NewStores sets up the backends. With s3 nil only the db backend exists.
func NewStores(defaultBackend string, s3 *S3) (*Stores, error) {
	st := &Stores{Default: defaultBackend, byName: map[string]Store{BackendDB: dbStore{}}}
	if s3 != nil {
		st.byName[BackendS3] = s3Store{s3}
	}
	if st.Default == "" {
		st.Default = BackendDB
	}
	if _, ok := st.byName[st.Default]; !ok {
		return nil, fmt.Errorf("asset storage %q is not configured", st.Default)
	}
	return st, nil
}

// get returns the backend called name.
func (st *Stores) get(name string) (Store, error) {
	s, ok := st.byName[name]
	if !ok {
		return nil, fmt.Errorf("assets are stored in %q, which is not configured", name)
	}
	return s, nil
}

// Read returns the content of the asset hash kept in backend, for backups.
func (st *Stores) Read(ctx context.Context, db dbq.DBTX, backend, hash string) ([]byte, error) {
	s, err := st.get(backend)
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, db, hash)
}

// Write stores the content of the asset hash in backend, for restores.
func (st *Stores) Write(ctx context.Context, tx dbq.DBTX, backend, hash, contentType string, data []byte) error {
	s, err := st.get(backend)
	if err != nil {
		return err
	}
	return s.Put(ctx, tx, hash, contentType, data)
}
