/**
 * Workspace feature holds (#408). A plugin on the root site with
 * `platform:tenancy` holds a website feature (a `feature.*` switch) off for
 * every site of a workspace, including sites created later. A feature is off
 * when any hold or its stored limit says so; holds never change the stored
 * limits. One row per workspace, feature and the plugin that set it.
 */
CREATE TABLE IF NOT EXISTS workspace_feature_holds (
  tenant_id VARCHAR(64) NOT NULL,
  feature_key VARCHAR(120) NOT NULL,
  plugin_id VARCHAR(255) NOT NULL,
  reason VARCHAR(500) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, feature_key, plugin_id)
);

CREATE INDEX IF NOT EXISTS idx_workspace_feature_holds_plugin ON workspace_feature_holds (plugin_id);
