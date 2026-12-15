# Permissions

Fidma has four roles. Each can do everything the one before it can.

| Role | Can |
|---|---|
| viewer | open, present and export files; see members |
| commenter | also comment |
| editor | also change content; create, rename, move, duplicate and trash; add viewers and commenters; manage share links |
| owner | also give and remove any role; delete for good from the trash |

Roles are given on a **team**, a **project** or a **file** and reach
downwards: the role someone has on a file is the highest of their roles on
its team, its project and the file itself. Admins of the installation are
owners everywhere. Whoever creates a team, project or file owns it.

- No role at all: the object does not exist for that person (404).
- A role that is too low: 403.
- A team always keeps at least one owner.
- Anyone may remove their own role; inherited roles stay.
- A **share link** gives viewer or commenter access on one file to anyone
  who opens it while signed in. Opening it never lowers a role someone has.
  A link expires after 24 hours unless its creator picks another time
  (or none). Revoking a link, or its expiry, stops new people from using
  it; roles it already gave stay until removed.
- Trashed files and files of trashed projects give no access until they
  are restored.

Every change to roles and share links is written to the audit log.

## In code

- `internal/access`: the roles and their order.
- `internal/workspace`: every API handler loads the object with the
  caller's role in the same query and checks it (`call.allowed`).
  `TestPermissionMatrix` checks each role, given at each level, against
  each kind of action.
- Joining a file's room (D-03) must call
  `workspace.FileRole(ctx, pool, userID, isAdmin, fileID)`: `None` refuses
  the join, `Viewer` and `Commenter` may only read, `Editor` and `Owner`
  may send updates.
- `web/src/sharing/`: the Share dialog (`ShareDialog`), opened from the
  editor's toolbar, a file's menu, a project's header and a team in the
  sidebar. It lists members (inherited roles read only), adds people found
  through `GET /users` (admins can invite a new email, which creates the
  account and gives the role), changes and removes roles as `mayManage`
  allows, and creates and revokes a file's share links.
