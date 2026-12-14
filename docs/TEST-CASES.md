# Test cases

## Before you start

Open three terminals, connected to Servers 2, 3 and 4, next to the browser. Run this in each one. It shows the disk live:

```bash
watch -n 1 tree /srv/storage/data
```

In the web app, sign in as the administrator and open **Server Monitor**. Drag File Explorer to the left edge and Server Monitor to the right edge to place them side by side.

Folders in Server Monitor start collapsed. A folder opens by itself when something inside it is new or differs between the servers. Open Server Monitor **before** test case 1, because "New" means new since you last closed it.

Every notification has **Show instruction**, which reveals the exact `ssh` or `rsync` command Server 5 distributed. The **Activity** window keeps all of them.

## Test case 1: create a folder

1. File Explorer > **New** > **Folder**, type `Private folder`, press **Create**.
2. **Expected:** `Private folder` appears in all three terminals. The notification shows a check for Servers 2, 3 and 4.

## Test case 2: upload files

1. Open `Private folder`. Press **Upload**, or drag files into the window.
2. **Expected:** the files appear on all three servers. Server Monitor shows the same checksum in each column.

## Test case 3: delete a file

1. Select a file and press **Delete**, then confirm.
2. **Expected:** it disappears from Servers 2 and 3, and **stays on Server 4**. Server Monitor shows "1 difference", and the file is listed in the **Recycle Bin**.

## Test case 4: Sync

1. Make the servers different by hand, to prove Sync repairs them.

   On Server 2, add a file:
   ```bash
   su - storage -c 'echo "made by hand" > "/srv/storage/data/Private folder/manual.txt"'
   ```
   On Server 3, add one that does not belong:
   ```bash
   su - storage -c 'echo "wrong" > /srv/storage/data/wrong.txt'
   ```
2. In Server Monitor press **Check again**. It lists the differences.
3. Press **Sync**.
4. **Expected:** "All three servers are the same". `manual.txt` is now on all three and in File Explorer, and `wrong.txt` is gone.
5. The file deleted in test case 3 has left Server 4's live folder, because all three must match, but the archive still has it:
   ```bash
   tree /srv/storage/versions
   ```
   It can still be restored from the Recycle Bin.

To bring deleted files back to all three servers instead, use the arrow beside Sync: **Restore missing, then sync**.

## Optional extras

- **Versions:** edit a `.txt` file in the web app twice, then open **Versions** and restore the first one.
- **Standby takes over:** power off Server 2 in DigitalOcean, then download a file. It comes from Server 3, after a wait of up to about 20 seconds.
- **Permissions:** add a department and a normal user in **Users**, give the department *Read* on `Private folder` with **Permissions**, then sign in as that user.
- **Database:** on Server 6, show the stored structure and URLs:
  ```bash
  psql -h localhost -U filesync -d filesync -c "SELECT path, url, size, revision FROM files"
  ```

## Submission checklist

- [ ] Source code as one zip. It must not contain `syncd.env`, which holds the database password.
- [ ] Video as a Google Drive link, set to **Anyone with the link**. Test it in a private browser window.
- [ ] Video shows the screen **and** webcam, with voice, and part of the installation.
- [ ] One PDF with the screenshots, Student ID, name and department:
  - [ ] DigitalOcean page listing all six droplets with their regions
  - [ ] SSH console of each of the six servers
  - [ ] `./syncd check` with six `[ OK ]` lines
  - [ ] `systemctl status` of `syncd` and `webapp`
  - [ ] each test case: the web app and the three terminals
- [ ] Zip, PDF and video link are submitted **separately**, not zipped together.
