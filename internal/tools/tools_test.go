package tools

import (
	"testing"

	"github.com/clbi/fidma/internal/access"
)

func names(ts []Tool) map[string]bool {
	m := map[string]bool{}
	for _, t := range ts {
		m[t.Name] = true
	}
	return m
}

func TestWriteToolsNeedARole(t *testing.T) {
	for _, tool := range All() {
		if tool.Write && !tool.Needs.Valid() {
			t.Errorf("%s changes data but has no Needs role", tool.Name)
		}
	}
}

func TestForRole(t *testing.T) {
	viewer := names(ForRole(access.Viewer))
	if !viewer["get_node_tree"] || viewer["add_comment"] || viewer["change_nodes"] {
		t.Fatalf("viewer: %v", viewer)
	}
	commenter := names(ForRole(access.Commenter))
	if !commenter["add_comment"] || !commenter["reply_comment"] || commenter["change_nodes"] {
		t.Fatalf("commenter: %v", commenter)
	}
	if editor := names(ForRole(access.Editor)); !editor["change_nodes"] {
		t.Fatalf("editor: %v", editor)
	}
	if none := names(ForRole(access.None)); none["add_comment"] {
		t.Fatalf("none: %v", none)
	}
}
