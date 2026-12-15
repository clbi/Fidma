package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/docjs"
)

func asErr[T error](err error, target *T) bool { return errors.As(err, target) }

var registry = []Tool{
	listFiles, getFile, getNodeTree, getNodes, findNodes, listComments,
	createFile, changeNodes, addComment, replyComment,
}

// nodeHelp describes the document for tool descriptions.
const nodeHelp = `A file has pages; each page holds nodes in a tree. Node types: frame, group, rectangle, ellipse, line, polygon, star, vector, text, image, component, component-set, instance. ` +
	`Positions (x, y) are relative to the parent's top left, in pixels; width, height, rotation (degrees). ` +
	`Common fields: name, visible, locked, opacity, fills and strokes (arrays of paints such as {"type":"solid","color":{"r":1,"g":0,"b":0,"a":1}} with channels 0 to 1), strokeWeight, cornerRadius, effects. ` +
	`Text nodes: characters, style ({"fontFamily":"Inter","fontSize":16,"fontWeight":400,...}), textAlign. Frames: clipsContent, layoutMode (none, horizontal, vertical) with itemSpacing and padding for auto layout. ` +
	`Use get_nodes to see every field of a node before changing it.`

func fileLink(env Env, fileID, nodeID string) string {
	if env.BaseURL == "" {
		return ""
	}
	l := env.BaseURL + "/file/" + url.PathEscape(fileID)
	if nodeID != "" {
		l += "?node=" + url.QueryEscape(nodeID)
	}
	return l
}

type fileArgs struct {
	FileID string `json:"fileId"`
}

func (a fileArgs) check() error { return required("fileId", a.FileID) }

var fileID = str("The file's id (from list_files)")

var listFiles = Tool{
	Name:        "list_files",
	Title:       "List files",
	Description: "Lists the design files you can open, by team and project, and the ones you opened recently. Filter by name with query.",
	Schema:      object(map[string]any{"query": str("Only files whose name contains this text")}),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			Query string `json:"query"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		type file struct {
			ID        string `json:"id"`
			Name      string `json:"name"`
			ProjectID string `json:"projectId"`
			Role      string `json:"role"`
			EditedAt  string `json:"editedAt"`
		}
		type project struct {
			ID    string `json:"id"`
			Name  string `json:"name"`
			Files []file `json:"files"`
		}
		type team struct {
			ID       string    `json:"id"`
			Name     string    `json:"name"`
			Projects []project `json:"projects"`
		}
		match := func(name string) bool {
			return a.Query == "" || strings.Contains(strings.ToLower(name), strings.ToLower(a.Query))
		}
		var teams []team
		if err := call(ctx, env, "GET", "/teams", &teams); err != nil {
			return nil, err
		}
		count := 0
		for i := range teams {
			if err := call(ctx, env, "GET", "/teams/"+teams[i].ID+"/projects", &teams[i].Projects); err != nil {
				return nil, err
			}
			for j := range teams[i].Projects {
				p := &teams[i].Projects[j]
				var files []file
				if err := call(ctx, env, "GET", "/projects/"+p.ID+"/files", &files); err != nil {
					return nil, err
				}
				p.Files = []file{}
				for _, f := range files {
					if match(f.Name) && count < 500 {
						p.Files = append(p.Files, f)
						count++
					}
				}
			}
		}
		var recent []file
		if err := call(ctx, env, "GET", "/files/recent?limit=20", &recent); err != nil {
			return nil, err
		}
		filtered := []file{}
		for _, f := range recent {
			if match(f.Name) {
				filtered = append(filtered, f)
			}
		}
		return map[string]any{"teams": teams, "recent": filtered}, nil
	},
}

func call(ctx context.Context, env Env, method, path string, out any) error {
	raw, err := env.API.Call(ctx, method, path, nil)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

var getFile = Tool{
	Name:        "get_file",
	Title:       "Get file",
	Description: "Shows a file's name, your role on it, its pages and a link to open it. " + nodeHelp,
	Schema:      object(map[string]any{"fileId": fileID}, "fileId"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a fileArgs
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := a.check(); err != nil {
			return nil, err
		}
		raw, err := env.API.Call(ctx, "GET", "/files/"+url.PathEscape(a.FileID), nil)
		if err != nil {
			return nil, err
		}
		var f map[string]any
		if err := json.Unmarshal(raw, &f); err != nil {
			return nil, err
		}
		pages, err := env.Files.Read(ctx, a.FileID, docjs.Read{Kind: "pages"})
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": f["id"], "name": f["name"], "role": f["role"], "editedAt": f["editedAt"],
			"pages": pages, "link": fileLink(env, a.FileID, "")}, nil
	},
}

var getNodeTree = Tool{
	Name:  "get_node_tree",
	Title: "Get node tree",
	Description: "Shows the tree of nodes under a page or node (all pages when nodeId is left out): id, type, name, position, size and text. " +
		"Deeper levels show childCount; ask again with that node's id to go further.",
	Schema: object(map[string]any{
		"fileId": fileID,
		"nodeId": str("A page or node id; leave out for all pages"),
		"depth":  integer("Levels below the root to show (default 3)", 0, 20),
		"limit":  integer("At most this many nodes (default 500)", 1, 2000),
	}, "fileId"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			fileArgs
			NodeID string `json:"nodeId"`
			Depth  *int   `json:"depth"`
			Limit  *int   `json:"limit"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := a.check(); err != nil {
			return nil, err
		}
		return env.Files.Read(ctx, a.FileID, docjs.Read{Kind: "tree", RootID: a.NodeID, Depth: a.Depth, Limit: a.Limit})
	},
}

var getNodes = Tool{
	Name:        "get_nodes",
	Title:       "Get nodes",
	Description: "Shows every field of the given nodes (null for ids that do not exist). " + nodeHelp,
	Schema:      object(map[string]any{"fileId": fileID, "nodeIds": strList("Node ids, at most 50")}, "fileId", "nodeIds"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			fileArgs
			NodeIDs []string `json:"nodeIds"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := a.check(); err != nil {
			return nil, err
		}
		if len(a.NodeIDs) == 0 || len(a.NodeIDs) > 50 {
			return nil, argErr("send 1 to 50 nodeIds")
		}
		return env.Files.Read(ctx, a.FileID, docjs.Read{Kind: "nodes", IDs: a.NodeIDs})
	},
}

var findNodes = Tool{
	Name:        "find_nodes",
	Title:       "Find nodes",
	Description: "Finds nodes whose name or text contains the query, in the whole file or under a node.",
	Schema: object(map[string]any{
		"fileId": fileID,
		"query":  str("Text to look for, any case"),
		"nodeId": str("Only under this page or node"),
		"limit":  integer("At most this many results (default 50)", 1, 500),
	}, "fileId", "query"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			fileArgs
			Query  string `json:"query"`
			NodeID string `json:"nodeId"`
			Limit  *int   `json:"limit"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := a.check(); err != nil {
			return nil, err
		}
		if err := required("query", a.Query); err != nil {
			return nil, err
		}
		return env.Files.Read(ctx, a.FileID, docjs.Read{Kind: "search", Query: a.Query, RootID: a.NodeID, Limit: a.Limit})
	},
}

var listComments = Tool{
	Name:        "list_comments",
	Title:       "List comments",
	Description: "Lists the comment threads of a file with all their comments, newest first. Each thread is pinned to a page point or a node.",
	Schema: object(map[string]any{
		"fileId": fileID,
		"status": enum("Which threads (default open)", "open", "resolved", "all"),
	}, "fileId"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			fileArgs
			Status string `json:"status"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := a.check(); err != nil {
			return nil, err
		}
		path := "/files/" + url.PathEscape(a.FileID) + "/comments"
		if a.Status != "" {
			path += "?resolved=" + url.QueryEscape(a.Status)
		}
		return env.API.Call(ctx, "GET", path, nil)
	},
}

var opSchema = map[string]any{
	"type": "object",
	"properties": map[string]any{
		"op":       enum("What to do", "create", "update", "move", "delete", "createPage"),
		"type":     str("create: the node type"),
		"id":       str("update, move, delete: the node's id, or $ref for a node made earlier in this call"),
		"parentId": str("create, move: the new parent (a page, frame, group or component), or $ref"),
		"position": integer("create, move: place among the parent's children, 0 is the bottom; default on top", 0, 100000),
		"fields":   map[string]any{"type": "object", "description": "create, update: field values"},
		"name":     str("createPage: the page's name"),
		"ref":      str("create, createPage: a name for the new node, to use as $ref in later operations"),
	},
	"required":             []string{"op"},
	"additionalProperties": false,
}

var createFile = Tool{
	Name:  "create_file",
	Title: "Create file",
	Needs: access.Editor,
	Description: "Creates a design file in a project (projectId from list_files) with one empty page, and returns its id, the page's id and a link. " +
		"Draw in it with change_nodes.",
	Write: true,
	Schema: object(map[string]any{
		"projectId": str("The project to create the file in (from list_files)"),
		"name":      str("The file's name; Untitled when left out"),
		"pageName":  str("The first page's name; Page 1 when left out"),
	}, "projectId"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			ProjectID string `json:"projectId"`
			Name      string `json:"name"`
			PageName  string `json:"pageName"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := required("projectId", a.ProjectID); err != nil {
			return nil, err
		}
		body := map[string]any{}
		if a.Name != "" {
			body["name"] = a.Name
		}
		raw, err := env.API.Call(ctx, "POST", "/projects/"+url.PathEscape(a.ProjectID)+"/files", body)
		if err != nil {
			return nil, err
		}
		var f struct {
			ID        string `json:"id"`
			Name      string `json:"name"`
			ProjectID string `json:"projectId"`
		}
		if err := json.Unmarshal(raw, &f); err != nil {
			return nil, err
		}
		// Seed the first page now, so the file opens with the page asked for
		// and its id can be used right away.
		res, err := env.Files.Edit(ctx, f.ID, []docjs.Op{{Op: "createPage", Name: a.PageName, Ref: "page"}}, nil)
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": f.ID, "name": f.Name, "projectId": f.ProjectID, "pageId": res.Created["page"],
			"link": fileLink(env, f.ID, "")}, nil
	},
}

var changeNodes = Tool{
	Name:  "change_nodes",
	Title: "Change nodes",
	Needs: access.Editor,
	Description: "Creates, changes, moves and deletes nodes in a file, all at once (one undo step for people in the file, who see the change live). " +
		"If an operation fails, nothing is changed. Returns the ids of created nodes by ref and the changed nodes' tree. " + nodeHelp,
	Write: true,
	Schema: object(map[string]any{
		"fileId":     fileID,
		"operations": map[string]any{"type": "array", "items": opSchema, "minItems": 1, "maxItems": 200},
	}, "fileId", "operations"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			fileArgs
			Operations []docjs.Op `json:"operations"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := a.check(); err != nil {
			return nil, err
		}
		if len(a.Operations) == 0 || len(a.Operations) > 200 {
			return nil, argErr("send 1 to 200 operations")
		}
		res, err := env.Files.Edit(ctx, a.FileID, a.Operations, nil)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"changed": len(res.Update) > 0, "created": res.Created, "link": fileLink(env, a.FileID, "")}
		return out, nil
	},
}

var addComment = Tool{
	Name:        "add_comment",
	Needs:       access.Commenter,
	Title:       "Add comment",
	Description: "Starts a comment thread on a file, pinned to a node (nodeId) or to a point on a page (pageId, x, y).",
	Write:       true,
	Schema: object(map[string]any{
		"fileId": fileID,
		"text":   str("The comment, plain text"),
		"nodeId": str("Pin the comment to this node"),
		"pageId": str("Without nodeId: the page to pin it on"),
		"x":      number("Without nodeId: x on the page"),
		"y":      number("Without nodeId: y on the page"),
	}, "fileId", "text"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			fileArgs
			Text   string  `json:"text"`
			NodeID string  `json:"nodeId"`
			PageID string  `json:"pageId"`
			X      float64 `json:"x"`
			Y      float64 `json:"y"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := a.check(); err != nil {
			return nil, err
		}
		if err := required("text", a.Text); err != nil {
			return nil, err
		}
		anchor := map[string]any{"pageId": a.PageID, "x": a.X, "y": a.Y}
		if a.NodeID != "" {
			raw, err := env.Files.Read(ctx, a.FileID, docjs.Read{Kind: "locate", IDs: []string{a.NodeID}})
			if err != nil {
				return nil, err
			}
			var loc []struct {
				PageID string  `json:"pageId"`
				X      float64 `json:"x"`
				Y      float64 `json:"y"`
			}
			if err := json.Unmarshal(raw, &loc); err != nil || len(loc) != 1 {
				return nil, fmt.Errorf("locate node: %v", err)
			}
			anchor = map[string]any{"pageId": loc[0].PageID, "x": loc[0].X, "y": loc[0].Y, "nodeId": a.NodeID, "offsetX": 0, "offsetY": 0}
		} else if a.PageID == "" {
			return nil, argErr("send nodeId, or pageId with x and y")
		}
		return env.API.Call(ctx, "POST", "/files/"+url.PathEscape(a.FileID)+"/comments", map[string]any{"body": a.Text, "anchor": anchor})
	},
}

var replyComment = Tool{
	Name:        "reply_comment",
	Needs:       access.Commenter,
	Title:       "Reply to comment",
	Description: "Replies in a comment thread.",
	Write:       true,
	Schema: object(map[string]any{
		"fileId":   fileID,
		"threadId": str("The thread's id (from list_comments)"),
		"text":     str("The reply, plain text"),
	}, "fileId", "threadId", "text"),
	Run: func(ctx context.Context, env Env, args json.RawMessage) (any, error) {
		var a struct {
			fileArgs
			ThreadID string `json:"threadId"`
			Text     string `json:"text"`
		}
		if err := decode(args, &a); err != nil {
			return nil, err
		}
		if err := a.check(); err != nil {
			return nil, err
		}
		if err := required("threadId", a.ThreadID); err != nil {
			return nil, err
		}
		if err := required("text", a.Text); err != nil {
			return nil, err
		}
		return env.API.Call(ctx, "POST", "/files/"+url.PathEscape(a.FileID)+"/comments/"+url.PathEscape(a.ThreadID)+"/replies", map[string]any{"body": a.Text})
	},
}
