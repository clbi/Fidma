package room

import (
	"encoding/binary"
	"errors"
)

var errMalformedAwareness = errors.New("room: malformed awareness update")

// ownAwareness returns the entries of a y-protocols awareness update that
// belong to clientID, re-encoded as an update, or nil when there are none.
// The encoding is lib0's: a varuint count, then per entry the varuint
// client id, the varuint clock and the state as a varuint-length string.
func ownAwareness(update []byte, clientID uint64) ([]byte, error) {
	b := update
	next := func() (uint64, error) {
		v, n := binary.Uvarint(b)
		if n <= 0 {
			return 0, errMalformedAwareness
		}
		b = b[n:]
		return v, nil
	}
	count, err := next()
	if err != nil {
		return nil, err
	}
	var kept [][]byte
	for range count {
		start := b
		id, err := next()
		if err != nil {
			return nil, err
		}
		if _, err := next(); err != nil {
			return nil, err
		}
		size, err := next()
		if err != nil || size > uint64(len(b)) {
			return nil, errMalformedAwareness
		}
		b = b[size:]
		if id == clientID {
			kept = append(kept, start[:len(start)-len(b)])
		}
	}
	if len(b) != 0 {
		return nil, errMalformedAwareness
	}
	if len(kept) == 0 {
		return nil, nil
	}
	out := binary.AppendUvarint(nil, uint64(len(kept)))
	for _, e := range kept {
		out = append(out, e...)
	}
	return out, nil
}
