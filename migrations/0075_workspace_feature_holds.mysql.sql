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
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tenant_id, feature_key, plugin_id),
  INDEX idx_workspace_feature_holds_plugin (plugin_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
