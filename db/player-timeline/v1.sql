-- V225: additive player timeline storage for an isolated staging trial.
-- Deliberately outside the automatic db/vNNN.sql migration sequence.
-- No existing athlete or game-log rows are changed, merged, or inferred.
-- Apply only after reviewing the existing athletes and intelligence_sources schemas.

create table if not exists player_identity_profiles (
 profile_id text primary key check (length(profile_id) between 1 and 160),
 sport text not null check (length(sport) between 1 and 80),
 display_name text not null,
 created_at timestamptz not null default now(),
 legacy_athlete_id text unique references athletes(id),
 legacy_link_evidence_ref text,
 check ((legacy_athlete_id is null) = (legacy_link_evidence_ref is null))
);

-- Reviewed mappings are versioned; a correction/revocation must be a new record.
-- Provider identity namespaces are explicit, not inferred from names or teams.
create table if not exists player_source_identity_reviews (
 source_id text not null references intelligence_sources(source_id),
 upstream_id text not null,
 sport text not null,
 identity_namespace text not null,
 vendor_player_id text not null,
 revision integer not null check (revision >= 0),
 profile_id text not null references player_identity_profiles(profile_id),
 status text not null check (status in ('REVIEWED','REVOKED')),
 reviewer_ref text not null,
 evidence_ref text not null,
 reviewed_at timestamptz not null,
 recorded_at timestamptz not null default now(),
 check (reviewed_at <= recorded_at),
 primary key(source_id,upstream_id,sport,identity_namespace,vendor_player_id,revision)
);
create index if not exists player_source_identity_profile_idx
 on player_source_identity_reviews(profile_id,recorded_at desc);

-- Immutable receipt records. A source observation ID may have multiple revisions;
-- different players in the same play have separate observation chains.
-- A hash is archive integrity evidence, not proof of upstream authenticity.
-- Payload is the exact normalized envelope text (not a reserialized jsonb value).
-- Receipt time must be supplied by the trusted ingestion adapter, not the provider.
create table if not exists player_timeline_observations (
 receipt_id bigint generated always as identity primary key,
 source_id text not null references intelligence_sources(source_id),
 upstream_id text not null,
 sport text not null,
 league text not null,
 identity_namespace text not null,
 vendor_player_id text not null,
 source_event_id text not null,
 source_observation_id text not null,
 source_revision integer not null check (source_revision >= 0),
 source_published_at timestamptz not null,
 received_at timestamptz not null,
 payload_json text not null check (octet_length(payload_json) between 1 and 65536),
 payload_sha256 text not null check (payload_sha256 ~ '^[a-f0-9]{64}$'),
 check(source_published_at <= received_at),
 unique(source_id,upstream_id,sport,league,identity_namespace,vendor_player_id,
  source_event_id,source_observation_id,source_revision,payload_sha256,received_at)
);
create index if not exists player_timeline_event_receipt_idx
 on player_timeline_observations(source_id,upstream_id,sport,league,identity_namespace,
  vendor_player_id,source_event_id,received_at);
create index if not exists player_timeline_player_receipt_idx
 on player_timeline_observations(source_id,upstream_id,sport,identity_namespace,
  vendor_player_id,received_at desc);

-- Unknown metrics remain in the exact envelope. Typed metrics cannot be combined
-- across sources until a reviewed definition provides equivalent units and semantics.
-- Future adapters must enforce append-only application permissions; these tables do
-- not by themselves prevent privileged updates or authenticate source/receipt clocks.
