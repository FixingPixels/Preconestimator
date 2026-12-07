import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ChevronRight, RefreshCw, Search } from "lucide-react";
import type { JobSummary } from "@shared/api";
import { NO_TOWN, townOf } from "@shared/jobs";
import { api, useApi, formatDate, formatDateTime } from "../lib/api";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

const COLLAPSED_KEY = "jobs.collapsedTowns";

/** Collapsed towns are a per-browser convenience; storage may be unavailable. */
function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

function saveCollapsed(towns: Set<string>) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...towns]));
  } catch {
    /* not saved; fine */
  }
}

export function JobsPage() {
  const navigate = useNavigate();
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
      (j) => !q || [j.name, j.number, j.address, j.jobCode, townOf(j)].some((v) => v?.toLowerCase().includes(q)),
    );
  }, [jobs, query]);

  // Towns A–Z; jobs keep the server's order within a town (jobs with packages first, newest number first).
  const towns = useMemo(() => {
    const byTown = new Map<string, JobSummary[]>();
    for (const j of shown) byTown.set(townOf(j), [...(byTown.get(townOf(j)) ?? []), j]);
    return [...byTown.entries()].sort(([a], [b]) => (a === NO_TOWN ? 1 : b === NO_TOWN ? -1 : a.localeCompare(b)));
  }, [shown]);

  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsed());
  function toggle(town: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(town)) next.delete(town);
      else next.add(town);
      saveCollapsed(next);
      return next;
    });
  }

  const lastSync = jobs?.reduce<string | null>(
    (max, j) => (j.lastSyncedAt && (!max || j.lastSyncedAt > max) ? j.lastSyncedAt : max),
    null,
  );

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
                  <TableHead className="hidden text-right sm:table-cell">Packages</TableHead>
                  <TableHead className="text-right">Bids in</TableHead>
                  <TableHead className="hidden md:table-cell">Next due</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {towns.flatMap(([town, list]) => {
                  // While searching, show every match regardless of collapsed towns.
                  const open = query.trim() !== "" || !collapsed.has(town);
                  const withPackages = list.filter((j) => j.packages > 0).length;
                  return [
                    <TableRow
                      key={`town:${town}`}
                      className="cursor-pointer bg-muted/50 hover:bg-muted"
                      onClick={() => toggle(town)}
                    >
                      <TableCell colSpan={6} className="py-2">
                        <button
                          type="button"
                          aria-expanded={open}
                          className="flex w-full items-center gap-2 text-left"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggle(town);
                          }}
                        >
                          <ChevronRight
                            className={`size-4 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
                          />
                          <span className="font-semibold">{town}</span>
                          <span className="text-xs text-muted-foreground">
                            {list.length} {list.length === 1 ? "job" : "jobs"}
                            {withPackages ? ` · ${withPackages} bidding` : ""}
                          </span>
                        </button>
                      </TableCell>
                    </TableRow>,
                    ...(open ? list : []).map((job) => (
                      <TableRow key={job.id} className="cursor-pointer" onClick={() => navigate(`/jobs/${job.id}`)}>
                        <TableCell className="pl-8 text-muted-foreground tabular-nums">{job.number ?? ""}</TableCell>
                        <TableCell className="whitespace-normal">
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
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">{job.packages || "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{job.bidsReceived || "—"}</TableCell>
                        <TableCell className="hidden md:table-cell">{formatDate(job.nextDue)}</TableCell>
                      </TableRow>
                    )),
                  ];
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
