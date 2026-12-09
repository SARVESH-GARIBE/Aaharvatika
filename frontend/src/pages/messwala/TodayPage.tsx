import { PERMISSIONS } from "@aaharvatika/shared";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { can } from "../../features/auth/permissions";
import { Section } from "../../features/billing/ui";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { AttentionList, TodayMealsGrid } from "../../features/today/TodayMeals";
import { useMessToday } from "../../features/today/today.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

/**
 * The messwala's daily view: every meal of the mess's today with its menu, status, expected and collected counts and
 * preparation changes, plus what needs attention. All figures come from the server's single Today read.
 */
export function TodayPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.MEALS_VIEW)) {
    return (
      <Alert tone="info" title="Today">
        Your role cannot see the daily dashboard.
      </Alert>
    );
  }
  if (membership.messStatus !== "ACTIVE") {
    return (
      <Alert tone="warning" title="Waiting for approval">
        The daily dashboard is available once this mess has been approved.
      </Alert>
    );
  }
  return <Today messId={membership.messId} />;
}

function Today({ messId }: { messId: string }) {
  const today = useMessToday(messId);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Daily operations" title="Today" description={today.data ? `${formatMenuDate(today.data.date)} · updates every minute` : "What to prepare and serve today."} />
      {today.isPending ? (
        <ListSkeleton label="Loading today…" rows={3} />
      ) : today.isError ? (
        <>
          <Alert tone="error">{describeError(today.error).message}</Alert>
          <Button onClick={() => void today.refetch()}>Try again</Button>
        </>
      ) : (
        <>
          <Section title="Needs attention">
            <AttentionList items={today.data.attention} base={`/m/${messId}`} />
          </Section>
          {!today.data.plansInUse ? (
            <Alert tone="info">Meal plans are not in use yet, so expected counts are zero until students subscribe.</Alert>
          ) : null}
          <TodayMealsGrid data={today.data} />
        </>
      )}
    </div>
  );
}
