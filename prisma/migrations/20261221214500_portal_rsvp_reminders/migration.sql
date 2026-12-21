BEGIN;
ALTER TABLE public."MediaPost" ADD COLUMN "reminderHours" integer NOT NULL DEFAULT 0
  CHECK ("reminderHours" IN (0,1,2,4,8,12,24) AND ("reminderHours" = 0 OR kind='event'));

CREATE SCHEMA bisu_media;
REVOKE ALL ON SCHEMA bisu_media FROM PUBLIC;
CREATE TABLE bisu_media.reminder_views (
  post_id text NOT NULL REFERENCES public."MediaPost"(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES public."User"(id) ON DELETE CASCADE,
  shown_at timestamptz NOT NULL,
  PRIMARY KEY (post_id,user_id)
);
CREATE INDEX reminder_views_user ON bisu_media.reminder_views(user_id);
COMMIT;
