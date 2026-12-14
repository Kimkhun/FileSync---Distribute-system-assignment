-- Server #6 : PostgreSQL schema
-- Run once by hand:  psql -h localhost -U filesync -d filesync -f schema.sql

BEGIN;

CREATE TABLE departments (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text NOT NULL UNIQUE
);

CREATE TABLE users (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username      text NOT NULL UNIQUE,
    full_name     text NOT NULL DEFAULT '',
    password_hash text NOT NULL,
    role          text NOT NULL CHECK (role IN ('admin', 'user')),
    department_id bigint REFERENCES departments(id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

-- Only the SHA-256 of a session token is stored, never the token itself.
CREATE TABLE sessions (
    token_hash  text PRIMARY KEY,
    user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at  timestamptz NOT NULL
);

-- File structure: folders form a tree, files hang off a folder.
CREATE TABLE folders (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent_id   bigint REFERENCES folders(id) ON DELETE CASCADE,
    name        text NOT NULL,
    path        text NOT NULL UNIQUE,           -- "Private folder/Reports"
    created_by  bigint REFERENCES users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX folders_parent ON folders(parent_id);

CREATE TABLE files (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    folder_id   bigint REFERENCES folders(id) ON DELETE CASCADE,
    name        text NOT NULL,
    path        text NOT NULL UNIQUE,           -- same relative path on servers 2, 3 and 4
    url         text GENERATED ALWAYS AS ('/api/files/' || id::text || '/download') STORED,
    size        bigint NOT NULL,
    sha256      text NOT NULL,
    revision    integer NOT NULL DEFAULT 1,
    uploaded_by bigint REFERENCES users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_folder ON files(folder_id);

-- Permission: an admin assigns a top-level folder to a user OR to a department.
-- Everything inside the folder inherits it.
CREATE TABLE folder_access (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    folder_id     bigint NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    user_id       bigint REFERENCES users(id) ON DELETE CASCADE,
    department_id bigint REFERENCES departments(id) ON DELETE CASCADE,
    can_write     boolean NOT NULL DEFAULT false,
    CHECK (num_nonnulls(user_id, department_id) = 1),
    UNIQUE (folder_id, user_id),
    UNIQUE (folder_id, department_id)
);

-- Every instruction server #5 distributed, and what each storage server answered.
CREATE TABLE activity (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at        timestamptz NOT NULL DEFAULT now(),
    username  text NOT NULL,
    action    text NOT NULL,
    path      text NOT NULL DEFAULT '',
    ok        boolean NOT NULL,
    steps     jsonb NOT NULL DEFAULT '[]'
);

COMMIT;
