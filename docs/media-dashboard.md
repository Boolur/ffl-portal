# Announcements and Media

Overview uses the existing per-role Pilot setting. Standard mode keeps the existing dashboard. Admins assign Media in User Management. Staff with multiple roles switch to Media from the profile menu. Staff Preview disables RSVP submissions. Only Media sees drafts, attendee names, recipient selections and invitation status.

## Publishing

- Use the Welcome Panel for the opening slide. Feature announcements or events in the rotating banner. All News opens other announcements.
- Create an Album to upload photos and videos. Existing shared links still work. Three albums fit on Overview. See All opens the complete list.
- Pick artwork, upload a cover or enter an HTTPS image link. An album without artwork uses its first browser-compatible photo. Re-upload an original to replace an older compressed cover.
- Add a name, job title, email, optional phone, photo and description to a Media Contact.
- Choose an event type and enter Pacific times. The calendar color follows that type. Add to Outlook opens a prefilled event. Download .ics supports other calendars.

## Invitations

Combine roles, teams, branches or individuals. Overlapping recipients count once. Under Branches, Manage branches assigns one state per person. Assignments persist independently of an event and start empty. Saving checks the preview against current membership. The saved audience stays fixed until the event is edited. An empty audience allows all Pilot users to view a regular event and never sends a broadcast.

Meetings require recipients and send invitations on publication. Other types have an invitation checkbox. Going requests an invitation. A decline, Maybe or cleared RSVP withdraws a previously requested calendar entry. Invitations include a signed-in link to that event alone. Selected staff can use it even without Pilot access. Accepting in Outlook does not change the portal RSVP. Rescheduling updates invitations. Removing recipients, unpublishing or deleting cancels outstanding invitations. Unpublishing retains the response list. Deleting removes it. Removing someone from a restricted audience also removes their response.

The production worker at `/api/internal/media/invites` runs each minute with `CRON_SECRET`. It uses existing Microsoft Graph credentials and `MS_SENDER_MEDIA_EMAIL` if set, otherwise the no-reply sender. Verify mail permissions for that sender. Recipients must be active staff with email notifications enabled and a verified work address. Legacy logins require a matching address in the private staff directory. Delivery rechecks eligibility. Invitations go out individually. The sent count records acceptance by Graph. Check message trace for uncertain results before retrying. Preview deployments and local development never send invitations.

## Storage and release

Production applies the Prisma migration automatically. New tables have row-level security enabled and use the server connection. The first upload creates the private `bisu-media-originals` bucket via the existing Supabase storage admin configuration. Project limits also apply. Albums accept 100 files, 50 MiB per photo and 1 GiB per video. Files upload directly without conversion. Original metadata can include locations. Check it before publishing.

The portal verifies ownership, file signatures, size and type before attaching files. Requests check current access and issue five-minute signed URLs. Canceled uploads cannot be published. Subsequent uploads clear expired drafts after 27 hours. Downloads keep the original bytes. Albums up to 64 MiB support ZIP download. Larger albums support folder saving where the browser permits. Individual downloads work in either case.

Set `BISU_MEDIA_ENABLED=false` and redeploy to pause the workspace, APIs and invitation worker. Review pending invitations before re-enabling delivery.
