BEGIN;
CREATE TABLE anjia.operator (
  account_id uuid PRIMARY KEY REFERENCES anjia.account
);
ALTER TABLE anjia.activity ADD COLUMN detail text;
CREATE TABLE anjia.listing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES anjia.account,
  city text NOT NULL, area text NOT NULL, title text NOT NULL,
  rooms text NOT NULL, price_wan numeric(12,2) NOT NULL CHECK (price_wan>0),
  facts text NOT NULL DEFAULT '', publication_consent_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','rejected','withdrawn')),
  review_note text NOT NULL DEFAULT '', reviewer uuid REFERENCES anjia.operator, reviewed_at timestamptz,
  revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX listing_city_active ON anjia.listing(city,price_wan,id) WHERE status='published';
CREATE INDEX listing_seller ON anjia.listing(seller_id,updated_at DESC);
CREATE TABLE anjia.inquiry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), listing_id uuid NOT NULL REFERENCES anjia.listing,
  listing_revision integer NOT NULL, demand_id uuid NOT NULL REFERENCES anjia.demand,
  demand_revision integer NOT NULL, asker uuid NOT NULL REFERENCES anjia.account,
  question text NOT NULL, answer text, answered_at timestamptz, asked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inquiry_listing_recent ON anjia.inquiry(listing_id,asked_at DESC);
CREATE INDEX inquiry_asker_recent ON anjia.inquiry(asker,asked_at DESC);
CREATE TABLE anjia.review_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, operator_id uuid NOT NULL REFERENCES anjia.operator,
  object_type text NOT NULL, object_id uuid NOT NULL, decision text NOT NULL, reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
