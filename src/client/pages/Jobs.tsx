import { useMemo, useState } from "react";
import { Link } from "react-router";
import { RefreshCw, Search } from "lucide-react";
import type { JobSummary } from "@shared/api";
import { api, useApi, formatDate, formatDateTime } from "../lib/api";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

export function JobsPage() {
  const [syncing, setSyncing] = useState(false);
  const [query, setQuery] = useState("");
  const { data: jobs, error, loading, reload } = useApi<JobSummary[]>("/api/jobs", syncing ? 3000 : undefined);

  async function sync() {
    setSyncing(true);
    try {
      await api("/api/jobtread/sync", { method: "POST" });
      // The sync runs in the background; poll for a while, then stop.
      setTimeout(() => {
        setSyncing(false);
        void reload();
      }, 45_000);
    } catch {
      setSyncing(false);
    }
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (jobs ?? []).filter(
      (j) => !q || [j.name, j.number, j.address, j.jobCode].some((v) => v?.toLowerCase().includes(q)),
    );
  }, [jobs, query]);

  const lastSync = jobs?.reduce<string | null>((max, j) => (j.lastSyncedAt && (!max || j.lastSyncedAt > max) ? j.lastSyncedAt : max), null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Jobs</h1>
          <p className="text-sm text-muted-foreground">
            From JobTread{lastSync ? ` · synced ${formatDateTime(lastSync)}` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search jobs"
              className="w-48 pl-8 sm:w-64"
            />
          </div>
          <Button variant="outline" onClick={sync} disabled={syncing}>
            <RefreshCw className={syncing ? "animate-spin" : ""} /> {syncing ? "Syncing…" : "Sync"}
          </Button>
        </div>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {!loading && jobs?.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">No jobs yet</CardTitle>
            <CardDescription>Click Sync to load jobs and vendors from JobTread.</CardDescription>
          </CardHeader>
        </Card>
      )}

      {shown.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12">#</TableHead>
                  <TableHead>Job</TableHead>
                  <TableHead className="hidden sm:table-cell">Code</TableHead>
                  <TableHead className="text-right">Packages</TableHead>
                  <TableHead className="text-right">Bids in</TableHead>
                  <TableHead className="hidden md:table-cell">Next due</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((job) => (
                  <TableRow key={job.id} className="cursor-pointer">
                    <TableCell className="text-muted-foreground tabular-nums">{job.number ?? ""}</TableCell>
                    <TableCell>
                      <Link to={`/jobs/${job.id}`} className="font-medium hover:underline">
                        {job.name}
                      </Link>
                      {job.status === "closed" && (
                        <Badge variant="secondary" className="ml-2">
                          Closed
                        </Badge>
                      )}
                      {job.address && <p className="text-xs text-muted-foreground">{job.address}</p>}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{job.jobCode ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{job.packages || "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{job.bidsReceived || "—"}</TableCell>
                    <TableCell className="hidden md:table-cell">{formatDate(job.nextDue)}</TableCell>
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
