BEGIN;
CREATE TABLE anjia.agent_room (
  demand_id uuid PRIMARY KEY REFERENCES anjia.demand,
  room_id text NOT NULL UNIQUE CHECK (length(room_id) BETWEEN 1 AND 255),
  credential_ref text NOT NULL CHECK (credential_ref ~ '^ANJIA_LINGER_AGENT_[A-Z0-9_]+$')
);
CREATE TABLE anjia.agent_task (
  demand_id uuid NOT NULL,
  revision integer NOT NULL,
  room_id text NOT NULL,
  invocation_id text NOT NULL UNIQUE,
  upstream_id text,
  generation bigint NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','waiting_for_approval','idle','failed','canceled')),
  report text NOT NULL DEFAULT '',
  PRIMARY KEY(demand_id, revision, room_id),
  FOREIGN KEY(demand_id,revision) REFERENCES anjia.demand_version
);
COMMIT;
