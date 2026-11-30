-- Email alerts for System health (session 31): which checks are failing and when people were last told.
CREATE TABLE health_alert_state (
  check_id          text PRIMARY KEY,
  title             text NOT NULL,
  failing_since     timestamptz NOT NULL,
  last_notified_at  timestamptz,
  last_detail       text
);
