// Database schema. SCHEMA is what a new database starts with. What changes after that goes into MIGRATIONS, each
// entry of which runs once, in order (PRAGMA user_version tracks progress).

import type { Db } from './sqlite'

/** The first published version's database. Its number is 13: the ones before it were never released. */
const FIRST = 13

const SCHEMA = `
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  -- People and sign-in
  CREATE TABLE users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, role TEXT NOT NULL DEFAULT 'user',
    color TEXT, kids INTEGER NOT NULL DEFAULT 0, pw_hash TEXT, created INTEGER NOT NULL, last_seen INTEGER,
    prefs TEXT,
    -- Kids profiles: an age-rating limit
    max_rating INTEGER, allow_unrated INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE sessions (
    token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created INTEGER NOT NULL, last_used INTEGER NOT NULL, client TEXT, device TEXT
  );

  -- Playlists and guides (whole objects as JSON: small tables)
  CREATE TABLE sources (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE epg_sources (id TEXT PRIMARY KEY, data TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);

  -- Imported content
  CREATE TABLE channels (
    id TEXT PRIMARY KEY, source_id TEXT NOT NULL, name TEXT NOT NULL, grp TEXT NOT NULL, logo TEXT, tvg_id TEXT,
    url TEXT, stream_id INTEGER, num REAL, archive_days INTEGER, catchup TEXT, extra TEXT
  );
  CREATE INDEX channels_src_grp ON channels (source_id, grp);

  CREATE TABLE movies (
    id TEXT PRIMARY KEY, source_id TEXT NOT NULL, name TEXT NOT NULL, grp TEXT NOT NULL, poster TEXT, rating REAL,
    year TEXT, added INTEGER, url TEXT, stream_id INTEGER, ext TEXT, extra TEXT
  );
  CREATE INDEX movies_src_grp ON movies (source_id, grp);
  CREATE INDEX movies_added ON movies (added);

  CREATE TABLE series (
    id TEXT PRIMARY KEY, source_id TEXT NOT NULL, name TEXT NOT NULL, grp TEXT NOT NULL, poster TEXT, plot TEXT,
    rating REAL, year TEXT, series_id INTEGER, added INTEGER, extra TEXT
  );
  CREATE INDEX series_src_grp ON series (source_id, grp);
  CREATE INDEX series_added ON series (added);

  CREATE TABLE episodes (
    id TEXT PRIMARY KEY, series_key TEXT NOT NULL, season INTEGER NOT NULL, episode INTEGER NOT NULL, title TEXT NOT NULL,
    url TEXT, stream_id INTEGER, ext TEXT, plot TEXT, duration REAL, image TEXT, extra TEXT
  );
  CREATE INDEX episodes_series ON episodes (series_key);

  CREATE TABLE groups (
    id TEXT PRIMARY KEY, source_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, count INTEGER NOT NULL, sort REAL NOT NULL
  );
  CREATE INDEX groups_src_kind ON groups (source_id, kind);

  CREATE TABLE epg_channels (id TEXT PRIMARY KEY, epg_source_id TEXT NOT NULL, names TEXT NOT NULL, display TEXT);
  CREATE INDEX epg_channels_src ON epg_channels (epg_source_id);

  CREATE TABLE programmes (
    id INTEGER PRIMARY KEY, epg_key TEXT NOT NULL, start INTEGER NOT NULL, stop INTEGER NOT NULL, title TEXT NOT NULL,
    descr TEXT, sub TEXT, is_new INTEGER, genre TEXT, cat TEXT, extra TEXT
  );
  -- With when each ends: whether one is on now or later (matching a channel to a guide asks that of
  -- thousands of guide channels) is read from the index alone, not from rows scattered over the file
  CREATE INDEX programmes_key_span ON programmes (epg_key, start, stop);
  CREATE INDEX programmes_stop ON programmes (stop);
  -- The guide asks every minute which channels show sport now. Only sport is in this one, with all
  -- the question needs: a few dozen pages read, not the whole programmes table.
  CREATE INDEX programmes_sports ON programmes (start, stop, epg_key) WHERE genre = 'sports';

  -- The words of the guide, for searching it: read from one end to the other, a big guide held everything
  -- up for the better part of a second with each search. It holds the words only and reads the rest from programmes.
  CREATE VIRTUAL TABLE programmes_words USING fts5(
    title, sub, descr, content='programmes', content_rowid='id', detail=none
  );
  CREATE TRIGGER programmes_words_new AFTER INSERT ON programmes BEGIN
    INSERT INTO programmes_words (rowid, title, sub, descr) VALUES (new.id, new.title, new.sub, new.descr);
  END;
  CREATE TRIGGER programmes_words_gone AFTER DELETE ON programmes BEGIN
    INSERT INTO programmes_words (programmes_words, rowid, title, sub, descr)
      VALUES ('delete', old.id, old.title, old.sub, old.descr);
  END;

  -- Guide match the admin pinned for a channel ('' = no guide)
  CREATE TABLE epg_pins (channel_id TEXT PRIMARY KEY, epg_key TEXT NOT NULL);

  -- Channels somebody said are one, where their names don't show it: versions of each other from then on
  CREATE TABLE chan_joins (channel_id TEXT PRIMARY KEY, key TEXT NOT NULL);
  CREATE INDEX chan_joins_key ON chan_joins (key);

  -- The numbers other apps know channels and titles by
  CREATE TABLE out_ids (n INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT UNIQUE NOT NULL);

  -- Per-user state ('first': the version of a channel, HD, FHD …, somebody chose to play first)
  CREATE TABLE chan_prefs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, channel_id TEXT NOT NULL,
    hidden INTEGER, sort REAL, first INTEGER, PRIMARY KEY (user_id, channel_id)
  );
  CREATE TABLE favorites (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_id TEXT NOT NULL, kind TEXT NOT NULL, added INTEGER NOT NULL,
    -- When somebody last opened its page: episodes found since then are new to them
    seen INTEGER, PRIMARY KEY (user_id, item_id)
  );
  CREATE INDEX favorites_kind ON favorites (user_id, kind);
  -- What a favourite series had, to tell which episodes are new
  CREATE TABLE followed (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  -- Groups somebody made themselves, beside Favourites: of channels, of movies or of shows
  CREATE TABLE my_groups (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    name TEXT NOT NULL, sort INTEGER NOT NULL
  );
  CREATE INDEX my_groups_user ON my_groups (user_id, kind);
  CREATE TABLE my_group_items (
    group_id TEXT NOT NULL REFERENCES my_groups(id) ON DELETE CASCADE, item_id TEXT NOT NULL, added INTEGER NOT NULL,
    PRIMARY KEY (group_id, item_id)
  );
  CREATE TABLE progress (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_id TEXT NOT NULL, kind TEXT NOT NULL,
    position REAL NOT NULL, duration REAL NOT NULL, updated INTEGER NOT NULL, title TEXT, hidden INTEGER,
    PRIMARY KEY (user_id, item_id)
  );
  CREATE INDEX progress_updated ON progress (user_id, updated);
  CREATE TABLE plays (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, item_id TEXT NOT NULL,
    group_id TEXT NOT NULL, title TEXT NOT NULL, sub TEXT, image TEXT, started INTEGER NOT NULL, updated INTEGER NOT NULL, seconds REAL NOT NULL,
    -- Which app or browser it was watched on, and on which device
    client TEXT, device TEXT
  );
  CREATE INDEX plays_user_started ON plays (user_id, started);
  CREATE INDEX plays_started ON plays (started);
  CREATE INDEX plays_device ON plays (device, started);

  -- The devices people watch on: what they are, and how much was sent to each (per day)
  CREATE TABLE devices (
    id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE SET NULL, name TEXT, data TEXT NOT NULL,
    created INTEGER NOT NULL, last_seen INTEGER NOT NULL
  );
  CREATE TABLE device_days (
    device TEXT NOT NULL, day INTEGER NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, problems INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (device, day)
  );

  -- Reminders, recordings, rules
  CREATE TABLE schedules (id TEXT PRIMARY KEY, data TEXT NOT NULL, start INTEGER NOT NULL, status TEXT NOT NULL);
  CREATE INDEX schedules_status ON schedules (status, start);
  CREATE TABLE recordings (id TEXT PRIMARY KEY, data TEXT NOT NULL, started INTEGER NOT NULL, status TEXT NOT NULL);
  CREATE TABLE series_rules (id TEXT PRIMARY KEY, data TEXT NOT NULL);

  -- Posters & details (provider info + TMDB), kept apart from imported rows so refreshes keep them
  CREATE TABLE art (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE tmdb (id TEXT PRIMARY KEY, data TEXT NOT NULL, fetched INTEGER NOT NULL);
  CREATE TABLE probes (id TEXT PRIMARY KEY, data TEXT NOT NULL, fetched INTEGER NOT NULL);

  -- Media library
  CREATE TABLE libraries (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE library_files (
    path TEXT PRIMARY KEY, library_id TEXT NOT NULL, item_id TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL
  );
  CREATE INDEX library_files_lib ON library_files (library_id);
  CREATE INDEX library_files_item ON library_files (item_id);

  -- Media servers (Plex, Jellyfin, Emby) whose content is brought in
  CREATE TABLE media_servers (id TEXT PRIMARY KEY, data TEXT NOT NULL);
`

/**
 * What changed since, the oldest first: the first entry makes version FIRST + 1. Only ever add to the end, and never
 * change an entry that has been released, nor SCHEMA: a new database goes through all of it too.
 */
const MIGRATIONS: string[] = [
  `
  -- What an admin calls a channel, and the picture it has, in place of the provider's: for everybody
  CREATE TABLE chan_looks (channel_id TEXT PRIMARY KEY, name TEXT, logo TEXT);
  -- One channel of a guide whose times are off, by so many minutes (a whole guide says so itself: its 'shift')
  CREATE TABLE epg_shifts (key TEXT PRIMARY KEY, minutes INTEGER NOT NULL);
  -- The order somebody put a list in: the channels of a group (the list is its key), or the groups themselves
  -- ('groups:live', 'groups:movie', 'groups:series'). What isn't in it comes after, in the provider's order.
  CREATE TABLE list_order (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, list TEXT NOT NULL, item_id TEXT NOT NULL,
    sort INTEGER NOT NULL, PRIMARY KEY (user_id, list, item_id)
  );
  `,
  `
  -- The lineup is the server's: one for everybody, set up by an admin (the IPTV Manager), and what other apps
  -- are given. Hidden channels, the stream that plays first, the order of lists and the groups somebody made were
  -- each profile's before: what the first admin had becomes the server's, and only Favourites stay a profile's.
  CREATE TABLE guide_channels (channel_id TEXT PRIMARY KEY, hidden INTEGER, first INTEGER);
  INSERT INTO guide_channels (channel_id, hidden, first)
    SELECT channel_id, hidden, first FROM chan_prefs
    WHERE user_id = (SELECT id FROM users WHERE role = 'admin' ORDER BY created, rowid LIMIT 1)
      AND (hidden = 1 OR first = 1);
  -- (the order of a profile's Favourites was kept with them, and stays the profile's)
  INSERT OR IGNORE INTO list_order (user_id, list, item_id, sort)
    SELECT user_id, 'fav', channel_id, CAST(sort AS INTEGER) FROM chan_prefs
    WHERE sort IS NOT NULL AND user_id NOT IN (SELECT user_id FROM list_order WHERE list = 'fav');
  DROP TABLE chan_prefs;
  CREATE TABLE guide_order (
    list TEXT NOT NULL, item_id TEXT NOT NULL, sort INTEGER NOT NULL, PRIMARY KEY (list, item_id)
  );
  INSERT INTO guide_order (list, item_id, sort)
    SELECT list, item_id, sort FROM list_order
    WHERE list <> 'fav' AND user_id = (SELECT id FROM users WHERE role = 'admin' ORDER BY created, rowid LIMIT 1);
  DELETE FROM list_order WHERE list <> 'fav';
  CREATE TABLE guide_groups (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, sort INTEGER NOT NULL);
  CREATE TABLE guide_group_items (
    group_id TEXT NOT NULL REFERENCES guide_groups(id) ON DELETE CASCADE, item_id TEXT NOT NULL,
    added INTEGER NOT NULL, PRIMARY KEY (group_id, item_id)
  );
  INSERT INTO guide_groups (id, kind, name, sort)
    SELECT id, kind, name, sort FROM my_groups
    WHERE user_id = (SELECT id FROM users WHERE role = 'admin' ORDER BY created, rowid LIMIT 1);
  INSERT INTO guide_group_items (group_id, item_id, added)
    SELECT i.group_id, i.item_id, i.added FROM my_group_items i JOIN guide_groups g ON g.id = i.group_id;
  DROP TABLE my_group_items;
  DROP TABLE my_groups;
  -- A provider's groups an admin left out of the lineup: not listed, and what is only in them neither
  CREATE TABLE guide_hidden_groups (group_id TEXT PRIMARY KEY);
  `,
  `
  -- Of a channel's versions that have an archive: the one an admin chose to play what was shown from
  ALTER TABLE guide_channels ADD COLUMN archive INTEGER;
  `,
  `
  -- Who signed in and who tried to: the same again from an address within minutes is one line (times)
  CREATE TABLE sign_ins (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    last INTEGER NOT NULL,
    times INTEGER NOT NULL DEFAULT 1,
    user_id TEXT,
    ok INTEGER NOT NULL,
    why TEXT,
    ip TEXT NOT NULL,
    outside INTEGER NOT NULL,
    agent TEXT,
    known INTEGER NOT NULL DEFAULT 0,
    home_ip INTEGER
  );
  CREATE INDEX sign_ins_last ON sign_ins (last);
  `,
  `
  -- A file may be in two libraries (a folder with films and shows, given to one of each): each knows it for itself.
  -- 'names': by which reading of file names its title was made (READ_BY in library/names.ts); 0 is before that was kept
  CREATE TABLE library_files_now (
    library_id TEXT NOT NULL, path TEXT NOT NULL, item_id TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL,
    mtime INTEGER NOT NULL, names INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (library_id, path)
  );
  INSERT INTO library_files_now (library_id, path, item_id, kind, size, mtime)
    SELECT library_id, path, item_id, kind, size, mtime FROM library_files;
  DROP TABLE library_files;
  ALTER TABLE library_files_now RENAME TO library_files;
  CREATE INDEX library_files_item ON library_files (item_id);
  `,
  `
  -- What kinds of programme are on now, of every channel at once (the filter above the guide): read from this alone.
  -- Through the index on when programmes end it was most of the table, seconds of it with a big guide, for every
  -- page with the guide open. It takes the place of the one that only had sport, which nothing asks for any more.
  CREATE INDEX programmes_kinds ON programmes (start, stop, epg_key, genre) WHERE genre IS NOT NULL;
  DROP INDEX IF EXISTS programmes_sports;
  `,
  `
  -- By which reading of file names a file's title was made (READ_BY in library/names.ts), beside the files and not
  -- among their columns: 0.2.0 puts a backup back column by column, and could restore none with one it doesn't know.
  -- A row of a file that is written anew is without it until that is said: 0.2.0, gone back to, reads names its way.
  CREATE TABLE library_names (
    library_id TEXT NOT NULL, path TEXT NOT NULL, read_by INTEGER NOT NULL, PRIMARY KEY (library_id, path)
  );
  INSERT INTO library_names (library_id, path, read_by) SELECT library_id, path, names FROM library_files WHERE names > 0;
  ALTER TABLE library_files DROP COLUMN names;
  CREATE TRIGGER library_files_anew AFTER INSERT ON library_files BEGIN
    DELETE FROM library_names WHERE library_id = new.library_id AND path = new.path;
  END;
  CREATE TRIGGER library_files_gone AFTER DELETE ON library_files BEGIN
    DELETE FROM library_names WHERE library_id = old.library_id AND path = old.path;
  END;
  `,
]

/** The version a database has once every entry has run */
export const SCHEMA_VERSION = FIRST + MIGRATIONS.length

/** From before the first release: there is no way from there to here */
export const tooOld = (version: number) => version > 0 && version < FIRST

export function migrate (db: Db) {
  const current = Number((db.get<{ user_version: number }>('PRAGMA user_version')?.user_version) ?? 0)
  if (tooOld(current)) throw new Error('This database was made by a version of broadcastr from before its first release.')
  const step = (sql: string, version: number) => db.tx(() => {
    db.exec(sql)
    db.exec(`PRAGMA user_version = ${version}`)
  })
  if (!current) step(SCHEMA, FIRST)
  for (let v = Math.max(current, FIRST); v < SCHEMA_VERSION; v++) step(MIGRATIONS[v - FIRST], v + 1)
  // (a copy from before that table was released made it without this one)
  if (!db.all<{ name: string }>('PRAGMA table_info(sign_ins)').some((c) => c.name === 'home_ip')) {
    db.exec('ALTER TABLE sign_ins ADD COLUMN home_ip INTEGER')
  }
}
