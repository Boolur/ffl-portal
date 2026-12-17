# Announcements pilot

The homepage and the authenticated media API read the active role, active account and fresh database preferences. The staff audience is limited to the individual account checked in mediaPilot.ts, using the same per-role Pilot preference as the pipeline. Standard mode preserves the request list and the existing role dashboards. The pilot changes no Arive controls.

Admins assign Media from User Management. Use Media alone for a content-only account. A person with multiple roles switches to Media from their profile menu. The editor, image uploads, published previews and response lists are available in this role without any loan workflow permissions. Publishing during the pilot reaches Media and the designated tester when Pilot is on. Changing the dashboard audience later will require a code change. Review and unpublish test content first.

Media can create announcements, events, media links and contact widgets. Saving a draft keeps it out of the staff view. A published event populates the calendar automatically. Featured events and announcements rotate on the dashboard. The date picker and calendar use Pacific time. Add to Calendar downloads an ICS file. Existing downloads do not synchronize after edits. The portal does not email invitations. RSVP changes in the portal persist, including those made in Staff Preview. Unpublishing preserves the roster. Deletion removes the event and its responses.

The production release applies the Prisma migration. Access to new tables uses the server database connection with row-level security enabled for public API roles. Uploaded pictures are served through the same permission checks as the feed. Linked images are requested by the browser from the chosen HTTPS host. Media links do not change external sharing permissions.

To pause all access, set BISU_MEDIA_ENABLED=false and redeploy. This stops new assignments and API access and restores the standard dashboard. Other roles on the same account remain available. Existing data and roles can stay in place.
