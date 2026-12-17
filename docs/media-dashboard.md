# Announcements and Media

All active staff with an assigned role eligible for the Team directory see published announcements, albums, contacts and events on the Dashboard, whether the pipeline Pilot is on or off. This includes administrators and Disclosure Specialists even though their profiles can be hidden in Team. Onboarding and retired workflow roles are excluded. Pipeline access, submission permissions and Team portrait controls keep their existing settings.

The Dashboard groups each role's existing navigation links. Admins see open requests across both desks, with shortcuts for their active tier. Each admin desk links to four active task queues and a separate history of completed requests. The info button expands each queue's description. These tools remain available when the media feed is disabled. Managers see both compact queues. Jr Processors see their own started files and shared new and completed queues. Sr Processors and Processing Managers retain their respective pipeline scopes. Loan officers and assistants open their request history from the status counts in the header.

To use the bundled BISU artwork, switch to Media, edit the welcome panel, an announcement, an event or an album, and expand **Premade Thumbnails & Banners**. Select a logo or symbol under **BISU Assets** and save. Uploaded photos and videos continue to use private storage.

Use **Meetings** and **New Meeting** to schedule a Teams call. Paste the join link from Microsoft Teams and select invitees. The portal sends Outlook invitations on publication and does not create a Teams conference. A draft can be saved before a link is available. Meetings use the existing event invitation and RSVP records and appear separately under **Upcoming Meetings**. The shared calendar includes both types, and **My Schedule** lists meetings and events marked Going or Maybe.

Admins assign Media in User Management. Staff with multiple roles switch to Media from the profile menu to edit. Staff Preview disables RSVP submissions. Only the active Media role sees drafts, attendee names, recipient selections and invitation status.

## Publishing

- Use the Welcome Panel for the opening slide. Feature announcements or events in the rotating banner. All News opens other announcements.
- Create an Album to upload photos and videos. Existing shared links still work. Three albums fit on the Dashboard. See All opens the complete list.
- Pick artwork, upload a cover or enter an HTTPS image link. An album without artwork uses its first browser-compatible photo. Re-upload an original to replace an older compressed cover.
- Add a name, job title, email, optional phone, photo and description to a Media Contact.
- Choose an event type and enter Pacific times. The calendar color follows that type. Add to Outlook opens a prefilled event. Download .ics supports other calendars.

## Invitations

Combine roles, teams, branches or individuals. Overlapping recipients count once. Under Branches, Manage branches assigns one state per person. Assignments persist independently of an event and start empty. Saving checks the preview against current membership. The saved audience stays fixed until the event is edited. Only selected staff can see and respond to a targeted event on their dashboard. An empty audience makes a published regular event visible to all eligible staff and never sends a broadcast.

Meetings require recipients and send invitations on publication. Other types have an invitation checkbox. Going requests an invitation. A decline, Maybe or cleared RSVP withdraws a previously requested calendar entry. Invitations include a signed-in link to that event alone. Selected staff can use it even without Pilot access. Accepting in Outlook does not change the portal RSVP. Rescheduling updates invitations. Removing recipients, unpublishing or deleting cancels outstanding invitations. Unpublishing retains the response list. Deleting removes it. Removing someone from a restricted audience also removes their response.

The production worker at `/api/internal/media/invites` runs each minute with `CRON_SECRET`. It uses existing Microsoft Graph credentials and `MS_SENDER_MEDIA_EMAIL` if set, otherwise the no-reply sender. Verify mail permissions for that sender. Recipients must be active staff with email notifications enabled and a verified work address. Legacy logins require a matching address in the private staff directory. Delivery rechecks eligibility. Invitations go out individually. The sent count records acceptance by Graph. Check message trace for uncertain results before retrying. Preview deployments and local development never send invitations.

## Storage and release

Production applies the Prisma migration automatically. New tables have row-level security enabled and use the server connection. The first upload creates the private `bisu-media-originals` bucket via the existing Supabase storage admin configuration. Project limits also apply. Albums accept 100 files, 50 MiB per photo and 1 GiB per video. Files upload directly without conversion. Original metadata can include locations. Check it before publishing.

The portal verifies ownership, file signatures, size and type before attaching files. Requests check current access and issue five-minute signed URLs. Canceled uploads cannot be published. Subsequent uploads clear expired drafts after 27 hours. Downloads keep the original bytes. Albums up to 64 MiB support ZIP download. Larger albums support folder saving where the browser permits. Individual downloads work in either case.

Set `BISU_MEDIA_ENABLED=false` and redeploy to pause the workspace, APIs and invitation worker. Review pending invitations before re-enabling delivery.
