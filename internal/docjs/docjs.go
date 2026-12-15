// Package docjs reads and edits Fidma files on the server (ADR 0005). It
// runs the editor's own document code, bundled from web/src/server/docjs.ts
// into docjs.js (`npm run build:docjs` in web/), in goja, a JavaScript
// engine written in Go. Each call replays the file's stored log, answers a
// read and applies edits, and returns the Yjs update the edits made.
package docjs

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"time"

	"github.com/dop251/goja"

	"github.com/clbi/fidma/internal/room"
)

//go:embed docjs.js
var bundle string

// Read asks for part of a file. Kind is pages, tree, nodes or search.
type Read struct {
	Kind   string   `json:"kind"`
	RootID string   `json:"rootId,omitempty"`
	Depth  *int     `json:"depth,omitempty"`
	Limit  *int     `json:"limit,omitempty"`
	IDs    []string `json:"ids,omitempty"`
	Query  string   `json:"query,omitempty"`
}

// Op is one edit: create, createPage, update, move or delete. A node made
// earlier in the same request is named "$ref" wherever an id is expected.
type Op struct {
	Op       string         `json:"op"`
	Type     string         `json:"type,omitempty"`
	ID       string         `json:"id,omitempty"`
	ParentID string         `json:"parentId,omitempty"`
	Position *int           `json:"position,omitempty"`
	Name     string         `json:"name,omitempty"`
	Fields   map[string]any `json:"fields,omitempty"`
	Ref      string         `json:"ref,omitempty"`
}

// Request is a read, edits, or both; edits are applied first.
type Request struct {
	Read *Read `json:"read,omitempty"`
	Ops  []Op  `json:"ops,omitempty"`
}

// Result is the answer to a request.
type Result struct {
	// Result is the answer to Read as JSON; null without one.
	Result json.RawMessage `json:"result"`
	// Created maps the refs of created nodes to their ids.
	Created map[string]string `json:"created"`
	// Update is the Yjs update with the edits; empty when nothing changed.
	Update []byte `json:"-"`
}

// ErrInvalid wraps errors the document code raised about the request, such
// as an unknown node or field. Their messages are meant for the caller.
var ErrInvalid = errors.New("invalid request")

// ErrTimeout is returned when a call runs longer than its context allows.
var ErrTimeout = errors.New("document code timed out")

// Runtime holds a few JavaScript VMs with the bundle loaded. A file is
// always handled by the same VM, which keeps the last files it loaded and
// applies only the updates it has not seen yet.
type Runtime struct {
	program *goja.Program
	slots   []chan *vm
}

type vm struct {
	rt        *goja.Runtime
	run       goja.Callable
	cachedSeq goja.Callable
	forget    goja.Callable
}

// New returns a runtime with size VMs, so at most size calls run at once.
func New(size int) (*Runtime, error) {
	if size < 1 {
		size = 1
	}
	prog, err := goja.Compile("docjs.js", bundle+"\n;globalThis.Docjs = Docjs;", true)
	if err != nil {
		return nil, fmt.Errorf("docjs: compile: %w", err)
	}
	r := &Runtime{program: prog, slots: make([]chan *vm, size)}
	for i := range r.slots {
		r.slots[i] = make(chan *vm, 1)
		r.slots[i] <- nil // VMs start on first use
	}
	return r, nil
}

func (r *Runtime) newVM() (*vm, error) {
	rt := goja.New()
	if err := rt.Set("__randomBytes", func(n int) goja.ArrayBuffer {
		b := make([]byte, n)
		_, _ = rand.Read(b)
		return rt.NewArrayBuffer(b)
	}); err != nil {
		return nil, err
	}
	if _, err := rt.RunProgram(r.program); err != nil {
		return nil, fmt.Errorf("docjs: load: %w", err)
	}
	exports := rt.Get("Docjs").ToObject(rt)
	v := &vm{rt: rt}
	for name, fn := range map[string]*goja.Callable{"run": &v.run, "cachedSeq": &v.cachedSeq, "forget": &v.forget} {
		f, ok := goja.AssertFunction(exports.Get(name))
		if !ok {
			return nil, fmt.Errorf("docjs: the bundle has no %s function", name)
		}
		*fn = f
	}
	return v, nil
}

func (r *Runtime) slot(fileID string) chan *vm {
	h := fnv.New32a()
	_, _ = h.Write([]byte(fileID))
	return r.slots[h.Sum32()%uint32(len(r.slots))]
}

// Run answers req about a file whose stored log is log. With edits, the
// caller stores Result.Update as the file's next update, or calls Forget
// when that fails.
func (r *Runtime) Run(ctx context.Context, fileID string, log room.Stored, req Request) (Result, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return Result{}, err
	}
	slot := r.slot(fileID)
	var v *vm
	select {
	case v = <-slot:
	default:
		select {
		case v = <-slot:
		case <-ctx.Done():
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return Result{}, ErrTimeout
			}
			return Result{}, ctx.Err()
		}
	}
	keep := true
	defer func() {
		if !keep {
			v = nil // an interrupted VM may be in any state
		}
		slot <- v
	}()
	if v == nil {
		if v, err = r.newVM(); err != nil {
			return Result{}, err
		}
	}
	if d, ok := ctx.Deadline(); ok {
		t := time.AfterFunc(time.Until(d), func() { v.rt.Interrupt(ErrTimeout) })
		defer t.Stop()
	}

	head := log.Head()
	cached, err := v.cachedSeq(goja.Undefined(), v.rt.ToValue(fileID))
	if err != nil {
		keep = false
		return Result{}, err
	}
	have := cached.ToInteger()
	// Reload from the snapshot when nothing is cached, or the cache is from
	// before the snapshot or ahead of the log (the log was replaced).
	reset := have < 0 || have < log.SnapshotSeq || have > head
	var bufs []any
	if reset && len(log.Snapshot) > 0 {
		bufs = append(bufs, v.rt.NewArrayBuffer(log.Snapshot))
	}
	for _, u := range log.Updates {
		if reset || u.Seq > have {
			bufs = append(bufs, v.rt.NewArrayBuffer(u.Data))
		}
	}
	if bufs == nil {
		bufs = []any{}
	}

	out, err := v.run(goja.Undefined(), v.rt.ToValue(fileID), v.rt.ToValue(reset), v.rt.ToValue(head),
		v.rt.ToValue(bufs), v.rt.ToValue(string(body)))
	if err != nil {
		var interrupted *goja.InterruptedError
		if errors.As(err, &interrupted) {
			keep = false
			return Result{}, ErrTimeout
		}
		var ex *goja.Exception
		if errors.As(err, &ex) {
			return Result{}, fmt.Errorf("%w: %s", ErrInvalid, message(ex))
		}
		keep = false
		return Result{}, err
	}
	obj := out.ToObject(v.rt)
	var res Result
	if err := json.Unmarshal([]byte(obj.Get("result").String()), &res); err != nil {
		return Result{}, fmt.Errorf("docjs: result: %w", err)
	}
	if ab, ok := obj.Get("update").Export().(goja.ArrayBuffer); ok {
		res.Update = append([]byte(nil), ab.Bytes()...)
	}
	return res, nil
}

// Forget drops what the runtime cached about a file, for example after an
// edit's update could not be stored.
func (r *Runtime) Forget(fileID string) {
	slot := r.slot(fileID)
	v := <-slot
	if v != nil {
		if _, err := v.forget(goja.Undefined(), v.rt.ToValue(fileID)); err != nil {
			v = nil
		}
	}
	slot <- v
}

// message is the JavaScript error's message without the stack.
func message(ex *goja.Exception) string {
	if o, ok := ex.Value().(*goja.Object); ok {
		if m := o.Get("message"); m != nil && !goja.IsUndefined(m) {
			return m.String()
		}
	}
	return ex.Value().String()
}
