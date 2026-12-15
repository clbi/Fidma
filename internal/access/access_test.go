package access

import (
	"encoding/json"
	"testing"
)

func TestRoles(t *testing.T) {
	for _, r := range []Role{Viewer, Commenter, Editor, Owner} {
		p, err := Parse(r.String())
		if err != nil || p != r || !r.Valid() {
			t.Errorf("%v: parse %v %v", r, p, err)
		}
		b, _ := json.Marshal(r)
		var back Role
		if err := json.Unmarshal(b, &back); err != nil || back != r {
			t.Errorf("%v: json %s %v", r, b, err)
		}
	}
	if _, err := Parse("admin"); err == nil {
		t.Error("parsed admin")
	}
	if None.Valid() || !Owner.Can(Editor) || Viewer.Can(Commenter) {
		t.Error("ordering")
	}
	if Max(Viewer, None, Editor, Commenter) != Editor || Max() != None {
		t.Error("Max")
	}
}
