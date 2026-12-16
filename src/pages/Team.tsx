import { Card, CardContent } from '../components/ui/Card';
import { PageHeader } from '../components/ui/PageHeader';
import { StaffThread } from '../components/StaffThread';

/**
 * The shared office-wide Team channel: one staff feed that doubles as an
 * announcements board. Staff post updates or quick questions, mention a
 * teammate, or mark a post as an announcement, which pins to the top, notifies
 * the whole team, and collects "Got it" acknowledgments. Staff only; never
 * shown in the tenant or realtor portal.
 */
export function Team() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Communication"
        title="Team"
        description="One place for the whole office. Post an update, ask a quick question, or share an announcement that pins to the top and reaches everyone."
      />
      <Card>
        <CardContent className="p-5">
          <StaffThread
            scope="team"
            channel
            emptyText="No posts yet. Share the first update with the team."
            heightClass="max-h-[62vh]"
          />
        </CardContent>
      </Card>
    </div>
  );
}
