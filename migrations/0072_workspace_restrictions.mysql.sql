/**
 * Workspace restrictions. A restricted workspace's staff keep the whole admin
 * to prepare their sites, but nothing goes public: content cannot be published
 * or scheduled, visitors see the coming-soon page, and plugins read the
 * restriction to stop taking orders or listing it. `admin_path` names the
 * restricting plugin's screen under `/admin/plugins/<plugin_id>/`, which the
 * admin links to. The platform's own workspace is never restricted. One
 * restriction per workspace. An empty table changes nothing.
 */
CREATE TABLE IF NOT EXISTS workspace_restrictions (
  tenant_id VARCHAR(64) NOT NULL,
  plugin_id VARCHAR(255) NOT NULL,
  admin_path VARCHAR(100) NOT NULL,
  reason VARCHAR(500) NULL,
  set_by VARCHAR(300) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tenant_id),
  INDEX idx_workspace_restrictions_plugin (plugin_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
