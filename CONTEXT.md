# Fidma domain glossary

**File**: one design document, kept as one Yjs document. Lives in a project. _Avoid_: document (fine in code about Yjs, not in the UI), board.

**Page**: one canvas inside a file. A file has at least one page.

**Node**: anything on a canvas (frame, group, rectangle, ellipse, line, vector, text, image, component, instance). Nodes form a tree through `parentId`; siblings are ordered by a fractional `index`. _Avoid_: layer in code (the layers panel shows nodes), shape (a shape is one kind of node).

**Frame**: a node that clips and lays out its children, and the unit for prototypes and exports. _Avoid_: artboard.

**Component**: a node marked as reusable. **Instance**: a copy linked to a component; it stores only its overrides. **Variant**: a component inside a component set, picked by property values.

**Style**: a named fill, text, effect or grid value. **Variable**: a named number, colour, string or boolean with modes (for example light and dark). A **library** is a file whose components, styles and variables are published to a team.

**Room**: the live editing session for one file on the server. The server relays and stores Yjs updates for the room but does not understand them.

**Snapshot**: the merged Yjs state of a file at one point. **Version**: a snapshot kept in the history, either an automatic checkpoint or a named version.

**Renderer**: the part of the canvas engine that draws the scene (Canvas 2D first, WebGL later). The editor never draws directly.
