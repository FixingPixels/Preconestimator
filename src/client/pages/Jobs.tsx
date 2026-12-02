import type { JobSummary } from "@shared/api";
import { useApi, formatDate, formatDateTime } from "../lib/api";
import { Badge } from "../components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

export function JobsPage() {
  const { data: jobs, error, loading } = useApi<JobSummary[]>("/api/jobs");

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Jobs</h1>
        <p className="text-sm text-muted-foreground">Bid packages and responses across active jobs.</p>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {!loading && jobs?.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">No jobs yet</CardTitle>
            <CardDescription>
              Jobs will load from JobTread and each job's Bid Tracker once those connections are set up (Phase 1).
              Check the System page to see which connections are configured.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {jobs && jobs.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Job</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead className="text-right">Packages</TableHead>
                  <TableHead className="text-right">Bids out</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead>Next due</TableHead>
                  <TableHead>Last synced</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {jobs.map((job) => (
                  <TableRow key={job.id}>
                    <TableCell className="font-medium">
                      {job.name}
                      {job.status === "closed" && (
                        <Badge variant="secondary" className="ml-2">
                          Closed
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>{job.jobCode ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{job.packages}</TableCell>
                    <TableCell className="text-right tabular-nums">{job.bidsOut}</TableCell>
                    <TableCell className="text-right tabular-nums">{job.bidsReceived}</TableCell>
                    <TableCell>{formatDate(job.nextDue)}</TableCell>
                    <TableCell className="text-muted-foreground">{formatDateTime(job.lastSyncedAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
