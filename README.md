# FileSync: distributed file synchronization on six servers

A web desktop for creating folders and uploading files. A central Go service copies every change to three storage servers in different locations, using `ssh` and `rsync`.

```
 Browser
    |
 Server 1   Web app (Node.js)            server1-webapp/
    |  /api
 Server 5   Sync service (Go) ---------- Server 6  PostgreSQL
    |  ssh + rsync instructions          server6-database/schema.sql
    |                                    server5-sync-service/
    +--> Server 2  Main storage
    |       |  rsync
    |       +-----> Server 3  Standby: live copy, serves reads if Server 2 is down
    |       +-----> Server 4  Archive: live copy + every old version
    +--> Servers 3 and 4: create folder, delete, health check
```

| Server | Role | Data on disk |
|---|---|---|
| 1 | Web interface; forwards `/api` to Server 5 | none |
| 2 | Main storage, the source of truth | `/srv/storage/data` |
| 3 | Standby (backup mode) | `/srv/storage/data` |
| 4 | Archive (archive mode) | `/srv/storage/data` and `/srv/storage/versions/<time>/` |
| 5 | Central service: decides, instructs, verifies, logs | temporary uploads only |
| 6 | Users, departments, permissions, folder tree, file URLs, activity log | PostgreSQL |

## What each action does

| Action in the web app | Server 2 | Server 3 | Server 4 |
|---|---|---|---|
| Create folder | created | created | created |
| Upload or save a file | stored first | copied from Server 2 | copied from Server 2; the replaced copy moves to `versions/` |
| Delete | removed | removed | **kept** |
| **Sync** | source | made identical to Server 2 | made identical to Server 2; anything removed or replaced moves to `versions/` |
| Restore missing, then sync | gets back files only Server 3 or 4 still has | made identical | made identical |

After a Sync, Server 5 reads all three disks again and compares SHA-256 checksums. It reports "the same" only if every file matches.

After Sync, a file deleted earlier no longer appears in Server 4's live folder, because the three servers must be the same. It is still on Server 4 under `versions/`, and can be restored from the Recycle Bin.

## Failure handling

- **Server 3 or 4 offline:** the upload still succeeds on Server 2, and the web app says which server missed it. Sync repairs it later.
- **Server 2 offline:** downloads come from Server 3. Changes are refused, so the servers cannot drift apart.
- **Server 2 loses its files:** a normal Sync stops instead of emptying the backups, and offers to copy the files back.

## Permissions

- **Administrators** create folders, users and departments, assign access, and run Sync.
- **Normal users** see only top-level folders assigned to them or to their department, as *Read* or *Read and write*. Subfolders inherit the permission.

## Documents

- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): install all six servers by typing the commands
- [docs/TEST-CASES.md](docs/TEST-CASES.md): how to demonstrate the four test cases
