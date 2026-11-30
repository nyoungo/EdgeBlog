-- ============================================================================
-- Edge Blog — migration 0016
--   移除后台「审计日志」：删掉 audit_log 表及其索引。
--   登录限流用的 login_attempts 与本表无关，保留。
-- ============================================================================

DROP INDEX IF EXISTS idx_audit_log_created;
DROP INDEX IF EXISTS idx_audit_log_action;
DROP TABLE IF EXISTS audit_log;
