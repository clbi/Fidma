// Package access defines the roles people have on teams, projects and files.
//
// A role on a team applies to its projects and files, and a role on a
// project to its files: the role on a file is the highest of the three.
// Admins of the installation are owners everywhere. The database stores
// roles as ranks so SQL can combine them with GREATEST().
package access

import (
	"encoding/json"
	"fmt"
)

// Role is a rank: a higher role can do everything a lower one can.
type Role int16

// The roles, from least to most.
const (
	None      Role = 0
	Viewer    Role = 1 // view, present, export
	Commenter Role = 2 // also comment
	Editor    Role = 3 // also change content, create, move and trash
	Owner     Role = 4 // also manage members and delete for good
)

var names = [...]string{"", "viewer", "commenter", "editor", "owner"}

// String returns the role's name as the API uses it.
func (r Role) String() string {
	if r < None || int(r) >= len(names) {
		return fmt.Sprintf("Role(%d)", int16(r))
	}
	return names[r]
}

// Parse returns the role with the given name.
func Parse(name string) (Role, error) {
	for i, n := range names {
		if i > 0 && n == name {
			return Role(i), nil
		}
	}
	return None, fmt.Errorf("unknown role %q: use viewer, commenter, editor or owner", name)
}

// Valid reports whether r is one of the four roles.
func (r Role) Valid() bool { return r >= Viewer && r <= Owner }

// Can reports whether r is at least need.
func (r Role) Can(need Role) bool { return r >= need }

// MarshalJSON writes the role's name.
func (r Role) MarshalJSON() ([]byte, error) { return json.Marshal(r.String()) }

// UnmarshalJSON reads a role's name.
func (r *Role) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	v, err := Parse(s)
	if err != nil {
		return err
	}
	*r = v
	return nil
}

// Max returns the highest of roles.
func Max(roles ...Role) Role {
	m := None
	for _, r := range roles {
		if r > m {
			m = r
		}
	}
	return m
}
