import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowLeft, ExternalLink, Plus } from "lucide-react";
import type { JobDetail } from "@shared/api";
import { sendJson, useApi, formatDate, formatMoney, versusBudget, TRADE_DIVISIONS } from "../lib/api";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";
import { AppliedBudgetsSummary, ApplySuggestedBudgets, JobBudgetCard } from "../components/Budget";

const selectClass =
  "border-input h-9 w-full rounded-md border bg-input-background px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

function JobCodeForm({ job, onSaved }: { job: JobDetail; onSaved: () => void }) {
  const [code, setCode] = useState(job.jobCode ?? "");
  const [error, setError] = useState<string | null>(null);
  const locked = job.packages.length > 0;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await sendJson(`/api/jobs/${job.id}`, "PATCH", { jobCode: code });
      setError(null);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <form onSubmit={save} className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <Label htmlFor="jobCode">Job code</Label>
        <Input
          id="jobCode"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="e.g. SECL"
          className="w-32 uppercase"
          disabled={locked}
          maxLength={8}
        />
      </div>
      {!locked && (
        <Button type="submit" variant="outline" disabled={!code || code === job.jobCode}>
          Save
        </Button>
      )}
      <p className="w-full text-xs text-muted-foreground">
        {locked
          ? "Used in package and bid IDs, so it can't change now."
          : "Used in package and bid IDs, e.g. SECL-07-01."}
      </p>
      {error && <p className="w-full text-xs text-destructive">{error}</p>}
    </form>
  );
}

function NewPackageForm({ job, onCreated }: { job: JobDetail; onCreated: (id: number) => void }) {
  const { data: trades } = useApi<string[]>("/api/trades");
  const [trade, setTrade] = useState("");
  const [division, setDivision] = useState("");
  const [budget, setBudget] = useState("");
  const [due, setDue] = useState("");
  const [scope, setScope] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Exact trade first, then by its first word ("Roofing - Asphalt" → Roofing).
    const key = TRADE_DIVISIONS[trade] ? trade : Object.keys(TRADE_DIVISIONS).find((k) => trade.startsWith(k));
    if (key) setDivision(TRADE_DIVISIONS[key]);
  }, [trade]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await sendJson<{ id: number }>(`/api/jobs/${job.id}/packages`, "POST", {
        trade,
        csiDivision: division,
        budgetCost: budget ? Number(budget.replace(/[$,]/g, "")) : null,
        dueDate: due || null,
        scopeSummary: scope || null,
      });
      onCreated(res.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={create} className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <Label htmlFor="trade">Trade</Label>
        <select id="trade" className={selectClass} value={trade} onChange={(e) => setTrade(e.target.value)} required>
          <option value="">Choose a trade</option>
          {(trades ?? []).map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="division">CSI division</Label>
        <Input
          id="division"
          value={division}
          onChange={(e) => setDivision(e.target.value)}
          placeholder="07"
          maxLength={2}
          required
        />
        {job.jobCode && division && (
          <p className="text-xs text-muted-foreground">
            Package ID {job.jobCode}-{division}
          </p>
        )}
      </div>
      <div className="space-y-1">
        <Label htmlFor="budget">Budget (cost)</Label>
        <Input
          id="budget"
          inputMode="decimal"
          value={budget}
          onChange={(e) => setBudget(e.target.value)}
          placeholder="6,500"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="due">Bids due</Label>
        <Input id="due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </div>
      <div className="space-y-1 sm:col-span-2">
        <Label htmlFor="scope">Scope</Label>
        <Textarea
          id="scope"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          rows={2}
          placeholder="Optional summary of what this package covers"
        />
      </div>
      {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
      <div className="sm:col-span-2">
        <Button type="submit" disabled={busy || !trade || !division}>
          Create package
        </Button>
      </div>
    </form>
  );
}

export function JobPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [poll, setPoll] = useState(false);
  const { data: job, error, reload } = useApi<JobDetail>(`/api/jobs/${id}`, poll ? 3000 : undefined);
  const [adding, setAdding] = useState(false);

  // Poll while a budget refresh or "apply suggested budgets" is running.
  const working = Boolean(job?.budget.syncing || job?.budget.applying);
  if (working !== poll) setPoll(working);
  // The summary of the last apply, until hidden (per browser session).
  const [hiddenApply, setHiddenApply] = useState<string | null>(null);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!job) return null;
  const live = job.packages.filter((p) => p.status !== "cancelled");
  const cancelled = job.packages.filter((p) => p.status === "cancelled");

  return (
    <div className="space-y-6">
      <div>
        <Link to="/" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Jobs
        </Link>
        <div className="mt-2 flex flex-wrap items-baseline gap-x-3">
          <h1 className="text-xl font-semibold">{job.name}</h1>
          {job.number && <span className="text-sm text-muted-foreground">Job #{job.number}</span>}
          {job.jobtreadJobId && (
            <a
              href={`https://app.jobtread.com/jobs/${job.jobtreadJobId}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              JobTread <ExternalLink className="size-3" />
            </a>
          )}
        </div>
        {job.address && <p className="text-sm text-muted-foreground">{job.address}</p>}
      </div>

      <Card>
        <CardContent className="pt-6">
          <JobCodeForm job={job} onSaved={reload} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base">Bid packages</CardTitle>
            <CardDescription>One package per trade being bid.</CardDescription>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {job.jobtreadJobId && live.length > 0 && (
              <ApplySuggestedBudgets jobId={job.id} budget={job.budget} onStarted={reload} />
            )}
            {job.jobCode && !adding && (
              <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                <Plus /> New package
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {job.budget.lastApply && hiddenApply !== job.budget.lastApply.at && !job.budget.applying && (
            <AppliedBudgetsSummary
              report={job.budget.lastApply}
              onDismiss={() => setHiddenApply(job.budget.lastApply!.at)}
            />
          )}
          {!job.jobCode && <p className="text-sm text-muted-foreground">Set a job code to create packages.</p>}
          {adding && <NewPackageForm job={job} onCreated={(pid) => navigate(`/packages/${pid}`)} />}
          {live.length > 0 && (
            <div className="-mx-6">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">Package</TableHead>
                    <TableHead>Trade</TableHead>
                    <TableHead className="text-right">Budget</TableHead>
                    <TableHead className="text-right">Bids</TableHead>
                    <TableHead className="text-right">Low bid</TableHead>
                    <TableHead className="hidden pr-6 md:table-cell">Due</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {live.map((p) => {
                    const vs = versusBudget(p.lowBid, p.budgetCost);
                    return (
                      <TableRow key={p.id}>
                        <TableCell className="pl-6">
                          <Link to={`/packages/${p.id}`} className="font-medium hover:underline">
                            {p.packageCode}
                          </Link>
                        </TableCell>
                        <TableCell className="max-w-xs whitespace-normal">
                          {p.trade}
                          {p.scopeSummary && (
                            <p className="line-clamp-2 text-xs text-muted-foreground" title={p.scopeSummary}>
                              {p.scopeSummary}
                            </p>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoney(p.budgetCost)}
                          <p className="text-xs text-muted-foreground">
                            {p.budgetLineCount
                              ? `${p.budgetLineCount} JobTread ${p.budgetLineCount === 1 ? "line" : "lines"}`
                              : p.budgetCost !== null
                                ? "entered by hand"
                                : ""}
                          </p>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{p.bidCount}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoney(p.lowBid)}
                          {vs && (
                            <p className={`text-xs ${vs.over ? "text-destructive" : "text-green-700"}`}>{vs.text}</p>
                          )}
                        </TableCell>
                        <TableCell className="hidden pr-6 md:table-cell">{formatDate(p.dueDate)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {cancelled.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Cancelled:{" "}
              {cancelled.map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ", "}
                  <Link to={`/packages/${p.id}`} className="hover:underline">
                    {p.packageCode}
                  </Link>{" "}
                  ({p.trade})
                </span>
              ))}
              . Not counted in budgets or suggestions.
            </p>
          )}
        </CardContent>
      </Card>

      <JobBudgetCard jobId={job.id} budget={job.budget} onChange={reload} />
    </div>
  );
}
