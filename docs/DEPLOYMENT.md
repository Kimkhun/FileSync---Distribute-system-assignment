# Manual deployment on DigitalOcean

Everything is typed by hand. There is no install script and no container.

Do the parts in order: database, storage servers, sync service, web app. Commands run as `root` unless a step says `su - <user>`.

## 1. Create six droplets

Image for all: **Ubuntu 24.04 LTS**. Give each droplet exactly this name, because it becomes the hostname.

| Droplet name | Role | Region | Memory |
|---|---|---|---|
| `server1` | Web app | Singapore | 512 MB or more |
| `server2` | Main storage | Singapore | 512 MB or more |
| `server3` | Standby | Frankfurt | 512 MB or more |
| `server4` | Archive | New York | 512 MB or more |
| `server5` | Sync service (compiles Go) | Singapore | **1 GB or more** |
| `server6` | PostgreSQL | Singapore | 1 GB |

Servers 1, 5 and 6 must be in the same region and the same VPC, because they talk over private addresses. New DigitalOcean accounts may have a droplet limit below six. If so, request an increase early.

Write the addresses down. Below, replace every `<...>` with your own value.

| Server | Use this address |
|---|---|
| 1 | `<PRIVATE_IP_1>` (and `<PUBLIC_IP_1>` for the browser) |
| 2, 3, 4 | `<PUBLIC_IP_2>`, `<PUBLIC_IP_3>`, `<PUBLIC_IP_4>` |
| 5 | `<PRIVATE_IP_5>` (and `<PUBLIC_IP_5>` for SSH) |
| 6 | `<PRIVATE_IP_6>` (and `<PUBLIC_IP_6>` for SSH) |

Connect to each one from your computer:

```bash
ssh root@<PUBLIC_IP_1>
```

## 2. On every server: updates and names

```bash
apt update
apt upgrade -y
nano /etc/hosts
```

Add these lines at the end. Save with `Ctrl+O`, `Enter`, and leave with `Ctrl+X`.

```
<PRIVATE_IP_1> server1
<PUBLIC_IP_2>  server2
<PUBLIC_IP_3>  server3
<PUBLIC_IP_4>  server4
<PRIVATE_IP_5> server5
<PRIVATE_IP_6> server6
```

On each server, leave out the line for the server you are on. DigitalOcean rebuilds this file at every reboot, so add the same lines to its template too:

```bash
nano /etc/cloud/templates/hosts.debian.tmpl
```

Turn on the firewall. Allow SSH **first**, or you lock yourself out:

```bash
ufw allow OpenSSH
ufw enable
```

## 3. Server 6: database

```bash
apt install -y postgresql
sudo -u postgres psql
```

At the `postgres=#` prompt. Use your own password, with letters and digits only, because it goes into a URL later:

```sql
CREATE USER filesync WITH PASSWORD '<DB_PASSWORD>';
CREATE DATABASE filesync OWNER filesync;
\q
```

Let PostgreSQL listen on the network:

```bash
nano /etc/postgresql/16/main/postgresql.conf
```

Find `#listen_addresses = 'localhost'` and change it to:

```
listen_addresses = '*'
```

Allow only Server 5, only encrypted:

```bash
nano /etc/postgresql/16/main/pg_hba.conf
```

Add at the end:

```
hostssl filesync filesync <PRIVATE_IP_5>/32 scram-sha-256
```

```bash
systemctl restart postgresql
ufw allow from <PRIVATE_IP_5> to any port 5432 proto tcp
```

From **your computer**, in the project folder, copy the schema:

```bash
scp server6-database/schema.sql root@<PUBLIC_IP_6>:/root/
```

Back on Server 6, create the tables and look at them:

```bash
psql -h localhost -U filesync -d filesync -f /root/schema.sql
psql -h localhost -U filesync -d filesync -c "\dt"
```

You should see 7 tables.

## 4. Servers 2, 3 and 4: storage

Do this on **all three**:

```bash
apt install -y rsync tree
adduser --disabled-password --gecos "" storage
mkdir -p /srv/storage/data
```

On **Server 4 only**, also create the place for old versions:

```bash
mkdir -p /srv/storage/versions
```

On **all three**:

```bash
chown -R storage:storage /srv/storage
su - storage
mkdir .ssh
chmod 700 .ssh
touch .ssh/authorized_keys
chmod 600 .ssh/authorized_keys
exit
```

On **Server 2 only**, create the key it uses to push files to Servers 3 and 4. Press Enter at every question:

```bash
su - storage
ssh-keygen -t ed25519
cat .ssh/id_ed25519.pub
exit
```

Copy the printed line. On **Server 3 and Server 4**, paste it into this file:

```bash
nano /home/storage/.ssh/authorized_keys
```

On **Server 2**, connect once to each and answer `yes`, so their identity is remembered. Each should print its name:

```bash
su - storage
ssh storage@server3 hostname
ssh storage@server4 hostname
exit
```

## 5. Server 5: sync service

Install rsync and Go:

```bash
apt install -y rsync
wget https://go.dev/dl/go1.26.3.linux-amd64.tar.gz
tar -C /usr/local -xzf go1.26.3.linux-amd64.tar.gz
/usr/local/go/bin/go version
```

Create the user that runs the service, and its SSH key. Press Enter at every question:

```bash
adduser --disabled-password --gecos "" filesync
su - filesync
ssh-keygen -t ed25519
cat .ssh/id_ed25519.pub
exit
```

Copy the printed line. On **Servers 2, 3 and 4**, add it as a **new line** in:

```bash
nano /home/storage/.ssh/authorized_keys
```

Back on **Server 5**, connect once to each and answer `yes`:

```bash
su - filesync
ssh storage@server2 hostname
ssh storage@server3 hostname
ssh storage@server4 hostname
exit
```

From **your computer**, copy the source code:

```bash
scp -r server5-sync-service root@<PUBLIC_IP_5>:/opt/syncd
```

On **Server 5**, prepare the folders and write the configuration:

```bash
mkdir -p /var/lib/syncd/staging
chown -R filesync:filesync /opt/syncd /var/lib/syncd
su - filesync
cd /opt/syncd
cp syncd.env.example syncd.env
chmod 600 syncd.env
nano syncd.env
```

Change `CHANGE_ME` to your database password, and the three `_REGION` names if you chose other regions.

Compile it, then test every connection:

```bash
/usr/local/go/bin/go build -o syncd .
./syncd check
```

Continue only when all six lines say `[ OK ]`:

```
[ OK ] Server 6 database
[ OK ] Server 5 -> Server 2 (server2)
[ OK ] Server 5 -> Server 3 (server3)
[ OK ] Server 5 -> Server 4 (server4)
[ OK ] Server 2 -> Server 3 (server3)
[ OK ] Server 2 -> Server 4 (server4)
Everything is connected.
```

Create your administrator account. It asks for a password of at least 8 characters, which stays hidden while you type:

```bash
./syncd adduser -username admin -name "Your Name" -role admin
exit
```

Make it a system service that starts at boot:

```bash
nano /etc/systemd/system/syncd.service
```

```ini
[Unit]
Description=FileSync central sync service
After=network-online.target
Wants=network-online.target

[Service]
User=filesync
WorkingDirectory=/opt/syncd
ExecStart=/opt/syncd/syncd serve
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable --now syncd
systemctl status syncd
ufw allow from <PRIVATE_IP_1> to any port 8080 proto tcp
```

Press `q` to leave the status screen.

## 6. Server 1: web app

```bash
apt install -y nodejs
node -v
```

From **your computer**:

```bash
scp -r server1-webapp root@<PUBLIC_IP_1>:/opt/webapp
```

On **Server 1**:

```bash
chmod -R a+rX /opt/webapp
curl -i http://server5:8080/api/me
nano /etc/systemd/system/webapp.service
```

The `curl` should answer `401` and "Please sign in." That proves Server 1 can reach Server 5.

```ini
[Unit]
Description=FileSync web app
After=network-online.target
Wants=network-online.target

[Service]
DynamicUser=yes
AmbientCapabilities=CAP_NET_BIND_SERVICE
Environment=PORT=80
Environment=API_URL=http://server5:8080
WorkingDirectory=/opt/webapp
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable --now webapp
systemctl status webapp
ufw allow 80/tcp
```

Open `http://<PUBLIC_IP_1>` and sign in. The site uses plain HTTP, so use a password you do not use anywhere else.

## Troubleshooting

| Problem | Where to look |
|---|---|
| "Cannot reach the sync service on Server 5" | Server 5: `systemctl status syncd` and `ufw status`. Server 1: `curl -i http://server5:8080/api/me` |
| A `[FAIL]` line with `Permission denied (publickey)` | That server's `/home/storage/.ssh/authorized_keys`: each key must be one unbroken line |
| `Host key verification failed` | Run the matching `ssh storage@serverN hostname` step again and answer `yes` |
| `[FAIL] Server 6 database` | Server 6: the `pg_hba.conf` address must be Server 5's **private** IP. Check `ufw status` |
| Any other error | Server 5: `journalctl -u syncd -n 50`. Server 1: `journalctl -u webapp -n 50` |

After changing the Go code: copy it again with `scp server5-sync-service/*.go root@<PUBLIC_IP_5>:/opt/syncd/`, run the `go build` line as `filesync`, then `systemctl restart syncd` as root.
