-- When a device last opened a signaling session with one of its runners
-- (ov-1549): the "last seen" the web app's account page shows beside each
-- device. Written by `/v1/rtc/open`, at most once a minute per device.
--
-- Additive only: a nullable column the previous worker never reads or writes.
-- NULL for a device that hasn't signaled since this landed.
ALTER TABLE device_keys ADD COLUMN last_seen_at INTEGER;
