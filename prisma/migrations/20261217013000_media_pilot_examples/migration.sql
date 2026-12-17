-- Run once in the pilot. These are ordinary, editable posts. Never replace
-- existing content (including drafts) and never populate the RSVP table.
WITH examples (id, kind, title, category, message, venue, starts, ends, featured, priority) AS (
  VALUES
    ('e68b8c4c-6f8e-4634-8449-e072efdeee13', 'announcement', 'Welcome to Announcements', 'BISU Home Loans',
     'Find company updates, upcoming events and ways to connect with the team.',
     '', NULL, NULL, false, 0),
    ('b77fbb38-7d91-4156-a4d7-ae6735ece725', 'event', 'White Elephant Gift Exchange', 'Holiday',
     'Bring one wrapped gift worth $25 or less and meet us in the Irvine break room at noon. We’ll draw numbers over lunch. Feel free to join us even if you’re skipping the swap!',
     '525 Technology Dr, Suite 200, Irvine, CA', TIMESTAMP '2026-12-23 20:00', TIMESTAMP '2026-12-23 21:30', true, 1),
    ('580b4d0d-b4cc-4dac-b37e-f641b257410d', 'announcement', 'Holiday Party Photos Are In', 'Team News',
     'Take a look back at our night together. Contact the Media team for the album and send us your favorite shots.',
     '', NULL, NULL, true, 2),
    ('8aaafd6e-2acc-4ac3-9ade-0be48495f780', 'event', '2027 Company Kickoff', 'All Hands',
     'Join the leadership team for breakfast, a look at our 2027 goals and an open Q&A. Bring one idea that would make life easier for your borrowers.',
     'Irvine Office · Training Room', TIMESTAMP '2027-01-06 17:00', TIMESTAMP '2027-01-06 18:00', true, 3),
    ('acf17635-b3ca-4cb0-8201-903af8710510', 'event', 'Team Headshot Day', 'Branding',
     'Stop by the studio for a new professional portrait. Wear a solid color and allow about ten minutes for your session.',
     'Irvine Office · Studio A', TIMESTAMP '2026-12-18 18:00', TIMESTAMP '2026-12-18 21:00', false, 4),
    ('711b7872-f7be-4c72-8340-586c642edfb6', 'event', 'New Year Coffee Social', 'Team Social',
     'Catch up with colleagues over coffee and pastries in the main lobby.',
     'Irvine Office · Lobby', TIMESTAMP '2027-01-12 16:30', TIMESTAMP '2027-01-12 17:00', false, 5),
    ('b6f50509-6d83-4264-a013-cde39bc3cf3f', 'announcement', 'Nominate A Teammate For The January Spotlight', 'Recognition',
     'Who made your day a little easier this month? Send their name and a short story to the Media team by December 28.',
     '', NULL, NULL, false, 6)
)
INSERT INTO "MediaPost" (id, kind, title, category, description, location, "start", "end",
                         featured, published, "imageUrl", url, email, "updatedAt")
SELECT id, kind::"MediaKind", title, category, message, venue, starts, ends,
       featured, true, '', '', '', (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - priority * INTERVAL '1 millisecond'
FROM examples e
WHERE priority = 0 OR NOT EXISTS (
  SELECT 1 FROM "MediaPost" p
  WHERE p.kind = e.kind::"MediaKind" AND lower(trim(p.title)) = lower(e.title)
)
ON CONFLICT (id) DO NOTHING;
