-- 003_spatial_and_trigram_indexes.sql
CREATE INDEX IF NOT EXISTS idx_road_nodes_loc_gist ON road_nodes USING GIST (location);
CREATE INDEX IF NOT EXISTS idx_road_segments_geom_gist ON road_segments USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_physical_addresses_entrance_gist ON physical_addresses USING GIST (building_entrance_geog);
CREATE INDEX IF NOT EXISTS idx_customer_map_pins_geog_gist ON customer_map_pins USING GIST (pin_geog);
CREATE INDEX IF NOT EXISTS idx_landmarks_anchor_gist ON landmarks USING GIST (landmark_anchor);
CREATE INDEX IF NOT EXISTS idx_route_instr_maneuver_gist ON route_instructions USING GIST (maneuver_point);
CREATE INDEX IF NOT EXISTS idx_route_instr_announce_gist ON route_instructions USING GIST (announcement_point);
CREATE INDEX IF NOT EXISTS idx_dest_obs_entrance_gist ON destination_observations USING GIST (observed_entrance_geog);

CREATE INDEX IF NOT EXISTS idx_route_instr_segment_idx
  ON route_instructions (incoming_segment_id, outgoing_segment_id, reliability_state);
CREATE INDEX IF NOT EXISTS idx_dest_obs_address_unit_idx
  ON destination_observations (physical_address_id, unit_id, reliability_state);

CREATE INDEX IF NOT EXISTS idx_address_aliases_trgm_gin
  ON address_aliases USING GIN (normalized_text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_physical_addresses_trgm_gin
  ON physical_addresses USING GIN (normalized_text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_landmarks_name_trgm_gin
  ON landmarks USING GIN (normalized_name gin_trgm_ops);
