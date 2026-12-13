BEGIN;
CREATE SCHEMA IF NOT EXISTS anjia;
CREATE TABLE anjia.account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id text NOT NULL, open_id text NOT NULL,
  UNIQUE(app_id, open_id)
);
CREATE TABLE anjia.broker (
  account_id uuid PRIMARY KEY REFERENCES anjia.account,
  name text NOT NULL, city text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','suspended')),
  applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE anjia.demand (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES anjia.account,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX demand_owner_recent ON anjia.demand(owner_id, updated_at DESC, id);
CREATE TABLE anjia.demand_version (
  demand_id uuid NOT NULL REFERENCES anjia.demand,
  revision integer NOT NULL,
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(demand_id, revision)
);
CREATE TABLE anjia.private_message (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  demand_id uuid NOT NULL REFERENCES anjia.demand,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX private_message_recent ON anjia.private_message(demand_id, id DESC);
CREATE TABLE anjia.handoff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  demand_id uuid NOT NULL, revision integer NOT NULL,
  city text NOT NULL,
  audience text NOT NULL CHECK (audience='approved_city_brokers'),
  summary jsonb NOT NULL, questions jsonb NOT NULL,
  confirmed_by uuid NOT NULL REFERENCES anjia.account,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  FOREIGN KEY (demand_id, revision) REFERENCES anjia.demand_version
);
CREATE UNIQUE INDEX handoff_one_active ON anjia.handoff(demand_id) WHERE closed_at IS NULL;
CREATE INDEX handoff_city_recent ON anjia.handoff(city, confirmed_at DESC, id) WHERE closed_at IS NULL;
CREATE TABLE anjia.broker_offer (
  handoff_id uuid NOT NULL REFERENCES anjia.handoff,
  broker_id uuid NOT NULL REFERENCES anjia.broker,
  offered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(handoff_id, broker_id)
);
CREATE TABLE anjia.service_opportunity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handoff_id uuid NOT NULL UNIQUE, broker_id uuid NOT NULL,
  accepted_by uuid NOT NULL REFERENCES anjia.account,
  accepted_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz,
  FOREIGN KEY(handoff_id,broker_id) REFERENCES anjia.broker_offer
);
CREATE TABLE anjia.activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  demand_id uuid NOT NULL REFERENCES anjia.demand, kind text NOT NULL,
  actor_id uuid NOT NULL REFERENCES anjia.account,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_demand_recent ON anjia.activity(demand_id, id DESC);
CREATE TABLE anjia.operation (
  actor_id uuid NOT NULL REFERENCES anjia.account,
  request_id uuid NOT NULL, fingerprint text NOT NULL, result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,request_id)
);
COMMIT;
