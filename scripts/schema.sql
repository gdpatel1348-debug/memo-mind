
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,salt TEXT NOT NULL,password TEXT NOT NULL,voice BLOB);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,email TEXT NOT NULL, UNIQUE(owner,id));
CREATE TABLE IF NOT EXISTS meetings(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),client TEXT NOT NULL,title TEXT NOT NULL,channel TEXT NOT NULL,created TEXT NOT NULL,consent TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('review','approved')),revision INTEGER NOT NULL,segments TEXT NOT NULL,digest TEXT NOT NULL,raw_audio BLOB,sample INTEGER NOT NULL,UNIQUE(owner,id),FOREIGN KEY(owner,client) REFERENCES clients(owner,id));
CREATE TABLE IF NOT EXISTS versions(meeting TEXT NOT NULL,version INTEGER NOT NULL,owner TEXT NOT NULL,created TEXT NOT NULL,digest TEXT NOT NULL,note TEXT NOT NULL,segments TEXT NOT NULL,PRIMARY KEY(meeting,version),FOREIGN KEY(owner,meeting) REFERENCES meetings(owner,id));
CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),event TEXT NOT NULL,ref TEXT NOT NULL,created TEXT NOT NULL,reason TEXT);
CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY,owner TEXT NOT NULL,meeting TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,url TEXT NOT NULL,status TEXT NOT NULL,source TEXT NOT NULL,created TEXT NOT NULL,FOREIGN KEY(owner,meeting) REFERENCES meetings(owner,id));
CREATE TABLE IF NOT EXISTS resources(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,url TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS meetings_owner_created ON meetings(owner,created DESC);
CREATE INDEX IF NOT EXISTS audit_owner_created ON audit(owner,created DESC);
CREATE INDEX IF NOT EXISTS actions_owner_created ON actions(owner,created DESC);
CREATE TRIGGER IF NOT EXISTS immutable_approved_update BEFORE UPDATE ON versions BEGIN SELECT RAISE(ABORT,'Approved version is immutable'); END;
CREATE TRIGGER IF NOT EXISTS immutable_approved_delete BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT,'Approved version is immutable'); END;
CREATE TRIGGER IF NOT EXISTS immutable_audit_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'Audit record is immutable'); END;
CREATE TRIGGER IF NOT EXISTS immutable_audit_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'Audit record is immutable'); END;
CREATE TRIGGER IF NOT EXISTS immutable_source BEFORE UPDATE OF consent,digest,raw_audio,sample ON meetings BEGIN SELECT RAISE(ABORT,'Source evidence is immutable'); END;

CREATE TABLE IF NOT EXISTS sources(meeting TEXT PRIMARY KEY,owner TEXT NOT NULL,segments TEXT NOT NULL,FOREIGN KEY(owner,meeting) REFERENCES meetings(owner,id));
CREATE TABLE IF NOT EXISTS consents(id TEXT PRIMARY KEY,owner TEXT NOT NULL,client TEXT NOT NULL,recorded TEXT NOT NULL,used INTEGER NOT NULL,FOREIGN KEY(owner,client) REFERENCES clients(owner,id));
CREATE TRIGGER IF NOT EXISTS immutable_original_update BEFORE UPDATE ON sources BEGIN SELECT RAISE(ABORT,'Original transcript is immutable'); END;
CREATE TRIGGER IF NOT EXISTS immutable_original_delete BEFORE DELETE ON sources BEGIN SELECT RAISE(ABORT,'Original transcript is immutable'); END;

PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS speech_activity(meeting TEXT PRIMARY KEY REFERENCES meetings(id),spans TEXT NOT NULL);
DROP TRIGGER IF EXISTS immutable_approved_delete;
CREATE TRIGGER immutable_approved_delete BEFORE DELETE ON versions WHEN meeting_deletion_allowed()=0 BEGIN SELECT RAISE(ABORT,'Approved version is immutable'); END;
DROP TRIGGER IF EXISTS immutable_original_delete;
CREATE TRIGGER immutable_original_delete BEFORE DELETE ON sources WHEN meeting_deletion_allowed()=0 BEGIN SELECT RAISE(ABORT,'Original transcript is immutable'); END;

CREATE TABLE IF NOT EXISTS review_drafts(meeting TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,note TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS meeting_participants(
  meeting TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
  client_name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meeting_agent_reviews(
  meeting TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
  source_digest TEXT NOT NULL,
  result TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS auth_attempts(bucket TEXT PRIMARY KEY,total INTEGER NOT NULL,expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS auth_attempts_expiry ON auth_attempts(expires);
