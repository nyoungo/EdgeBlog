-- ============================================================================
-- Edge Blog — migration 0014
--   * automation_tasks.times_of_day —— 一天内的多个执行时刻（JSON 字符串数组）
--
-- 设计说明：
--   * `time_of_day` 继续保留，存列表里的第一个时刻，兼容旧代码与旧客户端；
--   * `times_of_day` 存完整列表（如 ["09:00","12:00","18:00"]），'[]' 表示
--     沿用 `time_of_day` 的单一时刻；
--   * 纯 `ALTER TABLE ADD COLUMN`，不重建表（避免 0009 那种级联删除）。
-- ============================================================================

ALTER TABLE automation_tasks
  ADD COLUMN times_of_day TEXT NOT NULL DEFAULT '[]';
