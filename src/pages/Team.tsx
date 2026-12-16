import { Card, CardContent } from '../components/ui/Card';
import { PageHeader } from '../components/ui/PageHeader';
import { StaffThread } from '../components/StaffThread';

/**
 * The shared office-wide Team channel: one staff feed for announcements and
 * quick chatter, with the same compose, @mention, and unread behaviour as the
 * record discussions. Staff only; never shown in the tenant or realtor portal.
 */
export function Team() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Communication"
        title="Team"
        description="One place for the whole office. Post an update or ask a quick question, and mention a teammate to get their attention."
      />
      <Card>
        <CardContent className="p-5">
          <StaffThread
            scope="team"
            emptyText="No posts yet. Share the first update with the team."
            heightClass="max-h-[62vh]"
          />
        </CardContent>
      </Card>
    </div>
  );
}
