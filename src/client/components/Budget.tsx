import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Loader2, RefreshCw, Wand2 } from "lucide-react";
import type { ApplySuggestedReport, BudgetLineView, JobBudget, PackageDetail } from "@shared/api";
import { api, formatDateTime, formatMoney, sendJson } from "../lib/api";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";

/** Lines grouped by JobTread cost group, in JobTread's order. */
function byGroup(lines: BudgetLineView[]): Array<[string, BudgetLineView[]]> {
  const groups = new Map<string, BudgetLineView[]>();
  for (const l of lines) {
    const g = l.group ?? "Ungrouped";
    groups.set(g, [...(groups.get(g) ?? []), l]);
  }
  return [...groups.entries()];
}

function syncedLabel(budget: JobBudget): string {
  if (budget.syncing) return "Refreshing from JobTread…";
  return budget.syncedAt
    ? `From JobTread · refreshed ${formatDateTime(budget.syncedAt)}`
    : "Not loaded from JobTread yet";
}

/** Job page: the whole budget as JobTread has it, with the package each line is linked to. */
export function JobBudgetCard({ jobId, budget, onChange }: { jobId: number; budget: JobBudget; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const lines = budget.lines.filter((l) => !l.removed || l.packages.length);
  const fee = budget.totalPrice - budget.totalCost;

  async function refresh() {
    setError(null);
    try {
      await api(`/api/jobs/${jobId}/budget/sync`, { method: "POST" });
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle className="text-base">Budget</CardTitle>
          <CardDescription>{syncedLabel(budget)}</CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={refresh} disabled={budget.syncing}>
          {budget.syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />} Refresh
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {!lines.length && !budget.syncing && (
          <p className="text-sm text-muted-foreground">Click Refresh to load this job's budget from JobTread.</p>
        )}
        {lines.length > 0 && (
          <>
            <p className="text-sm">
              <span className="font-semibold tabular-nums">{formatMoney(budget.totalCost)}</span> cost
              <span className="text-muted-foreground">
                {" "}
                · {formatMoney(budget.totalPrice)} price{fee > 0.5 ? ` (fee ${formatMoney(fee)})` : ""} · {lines.length}{" "}
                lines
              </span>
            </p>
            <div className="-mx-6 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">Line</TableHead>
                    <TableHead className="hidden md:table-cell">Cost code</TableHead>
                    <TableHead className="text-right">Cost</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">Price</TableHead>
                    <TableHead className="pr-6">Package</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {byGroup(lines).flatMap(([group, rows]) => [
                    <TableRow key={`g:${group}`} className="bg-muted/50 hover:bg-muted/50">
                      <TableCell colSpan={5} className="pl-6 text-xs font-medium text-muted-foreground">
                        {group}
                      </TableCell>
                    </TableRow>,
                    ...rows.map((l) => (
                      <TableRow key={l.id} className={l.removed ? "opacity-60" : ""}>
                        <TableCell className="pl-6 whitespace-normal">
                          <span className={l.removed ? "line-through" : ""}>{l.name}</span>
                          {l.removed && (
                            <Badge variant="outline" className="ml-2">
                              Removed in JobTread
                            </Badge>
                          )}
                          {l.description && <p className="text-xs text-muted-foreground">{l.description}</p>}
                        </TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                          {[l.costCode, l.costCodeName].filter(Boolean).join(" ") || "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(l.cost)}</TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">
                          {formatMoney(l.price)}
                        </TableCell>
                        <TableCell className="pr-6">
                          {l.packages.map((p) => (
                            <Link key={p.id} to={`/packages/${p.id}`}>
                              <Badge
                                variant={p.cancelled ? "outline" : "secondary"}
                                className={`mr-1 ${p.cancelled ? "text-muted-foreground line-through" : ""}`}
                                title={p.cancelled ? "Cancelled package: this line doesn't count toward it" : undefined}
                              >
                                {p.packageCode}
                              </Badge>
                            </Link>
                          ))}
                        </TableCell>
                      </TableRow>
                    )),
                  ])}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Checklist of the job's budget lines; saves the package's selection. */
function ChooseLines({ pkg, onSaved, label }: { pkg: PackageDetail; onSaved: () => void; label: string }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const suggested = useMemo(() => new Set(pkg.suggestedLineIds), [pkg.suggestedLineIds]);
  const live = pkg.jobBudget.lines.filter((l) => !l.removed || pkg.budgetLineIds.includes(l.id));
  const total = live.filter((l) => selected.has(l.id) && !l.removed).reduce((n, l) => n + l.cost, 0);

  function onOpenChange(next: boolean) {
    // Start from what's linked, or the suggestions when nothing is.
    if (next) setSelected(new Set(pkg.budgetLineIds.length ? pkg.budgetLineIds : pkg.suggestedLineIds));
    setError(null);
    setOpen(next);
  }

  async function save() {
    setBusy(true);
    try {
      await sendJson(`/api/packages/${pkg.package.id}/budget-lines`, "PUT", { lineIds: [...selected] });
      setOpen(false);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Budget lines for {pkg.package.packageCode}</DialogTitle>
          <DialogDescription>
            The package's budget becomes the total cost of the lines you choose. Lines marked Suggested match the trade.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {byGroup(live).map(([group, rows]) => (
            <div key={group}>
              <p className="mb-1 text-xs font-medium text-muted-foreground">{group}</p>
              <div className="divide-y rounded-md border">
                {rows.map((l) => {
                  const elsewhere = l.packages.filter((p) => p.id !== pkg.package.id && !p.cancelled);
                  return (
                    <label key={l.id} className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-muted/50">
                      <Checkbox
                        className="mt-0.5"
                        checked={selected.has(l.id)}
                        onCheckedChange={(v) =>
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (v) next.add(l.id);
                            else next.delete(l.id);
                            return next;
                          })
                        }
                      />
                      <span className="min-w-0 flex-1 text-sm">
                        {l.name}
                        {suggested.has(l.id) && (
                          <Badge variant="outline" className="ml-2 border-green-300 text-green-800">
                            Suggested
                          </Badge>
                        )}
                        {elsewhere.map((p) => (
                          <Badge key={p.id} variant="secondary" className="ml-2">
                            Also in {p.packageCode}
                          </Badge>
                        ))}
                        {l.description && <span className="block text-xs text-muted-foreground">{l.description}</span>}
                      </span>
                      <span className="text-sm tabular-nums">{formatMoney(l.cost)}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="items-center gap-3 sm:justify-between">
          <p className="text-sm">
            {selected.size} {selected.size === 1 ? "line" : "lines"} ·{" "}
            <span className="font-semibold tabular-nums">{formatMoney(total)}</span>
          </p>
          <Button onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Package page: which budget lines the package covers, and the budget they add up to. */
export function PackageBudgetCard({ pkg, onSaved }: { pkg: PackageDetail; onSaved: () => void }) {
  const linked = pkg.jobBudget.lines.filter((l) => pkg.budgetLineIds.includes(l.id));
  const suggested = pkg.jobBudget.lines.filter((l) => pkg.suggestedLineIds.includes(l.id));
  const [busy, setBusy] = useState(false);
  const hasBudget = pkg.jobBudget.lines.length > 0;

  async function useSuggested() {
    setBusy(true);
    try {
      await sendJson(`/api/packages/${pkg.package.id}/budget-lines`, "PUT", { lineIds: pkg.suggestedLineIds });
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle className="text-base">Budget</CardTitle>
          <CardDescription>
            {linked.length
              ? `${formatMoney(pkg.package.budgetCost)} at cost, from ${linked.length} JobTread ${linked.length === 1 ? "line" : "lines"}`
              : pkg.package.budgetCost !== null
                ? `${formatMoney(pkg.package.budgetCost)} at cost, entered by hand`
                : "No budget yet"}
          </CardDescription>
        </div>
        {hasBudget && (
          <ChooseLines pkg={pkg} onSaved={onSaved} label={linked.length ? "Change lines" : "Choose lines"} />
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {!hasBudget && (
          <p className="text-sm text-muted-foreground">
            Load the job's budget from JobTread (Budget → Refresh on the{" "}
            <Link to={`/jobs/${pkg.package.jobId}`} className="underline">
              job page
            </Link>
            ) to link this package to its budget lines.
          </p>
        )}

        {linked.length > 0 && (
          <ul className="divide-y text-sm">
            {linked.map((l) => (
              <li key={l.id} className="flex items-start justify-between gap-3 py-2">
                <span className={l.removed ? "line-through opacity-60" : ""}>
                  {l.name}
                  {l.removed && <span className="ml-2 text-xs text-destructive">removed in JobTread, not counted</span>}
                  {l.description && <span className="block text-xs text-muted-foreground">{l.description}</span>}
                </span>
                <span className="tabular-nums">{formatMoney(l.cost)}</span>
              </li>
            ))}
          </ul>
        )}

        {!linked.length && suggested.length > 0 && (
          <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm dark:border-green-900 dark:bg-green-950/40">
            <p className="font-medium">Suggested from JobTread</p>
            <ul className="mt-1 space-y-0.5">
              {suggested.map((l) => (
                <li key={l.id} className="flex justify-between gap-3">
                  <span>{l.name}</span>
                  <span className="tabular-nums">{formatMoney(l.cost)}</span>
                </li>
              ))}
            </ul>
            <Button size="sm" className="mt-2" onClick={useSuggested} disabled={busy}>
              Use these ({formatMoney(suggested.reduce((n, l) => n + l.cost, 0))})
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Job page: refresh the budget from JobTread and link suggested lines to every
 * package that has none, after a confirmation that says what will happen.
 */
export function ApplySuggestedBudgets({
  jobId,
  budget,
  onStarted,
}: {
  jobId: number;
  budget: JobBudget;
  onStarted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setError(null);
    try {
      await api(`/api/jobs/${jobId}/budget/apply-suggested`, { method: "POST" });
      setOpen(false);
      onStarted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={budget.applying}>
          {budget.applying ? <Loader2 className="animate-spin" /> : <Wand2 />}
          {budget.applying ? "Applying budgets…" : "Apply suggested budgets from JobTread"}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Apply suggested budgets from JobTread?</DialogTitle>
          <DialogDescription>
            This refreshes the job's budget from JobTread, then links the suggested budget lines to every package that
            has none linked yet. Each of those packages' budgets becomes the total cost of its lines. Packages you have
            already linked are left as they are, and you can change any package afterwards with Change lines.
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button onClick={start}>Apply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What the last "Apply suggested budgets" did, so wrong matches are easy to spot. */
export function AppliedBudgetsSummary({ report, onDismiss }: { report: ApplySuggestedReport; onDismiss: () => void }) {
  return (
    <div className="rounded-md border bg-muted/30 p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <p className="font-medium">
          {report.applied.length
            ? `Suggested budgets applied ${formatDateTime(report.at)}: ${report.applied.length} ${report.applied.length === 1 ? "package" : "packages"}`
            : `Suggested budgets checked ${formatDateTime(report.at)}: nothing new to apply`}
        </p>
        <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={onDismiss}>
          Hide
        </button>
      </div>
      {report.applied.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {report.applied.map((a) => (
            <li key={a.packageCode} className="flex flex-wrap justify-between gap-x-3">
              <span>
                <span className="font-medium">{a.packageCode}</span>{" "}
                <span className="text-muted-foreground">
                  ← {a.lines.join(", ")}
                  {a.basis === "division" ? " (by CSI division)" : ""}
                </span>
              </span>
              <span className="tabular-nums">{formatMoney(a.total)}</span>
            </li>
          ))}
        </ul>
      )}
      {report.shared.length > 0 && (
        <div className="mt-2 text-amber-800 dark:text-amber-300">
          <p className="font-medium">Counted in more than one package (check these):</p>
          <ul className="list-disc pl-5">
            {report.shared.map((s) => (
              <li key={s.line}>
                {s.line}: {s.packages.join(", ")}
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.noSuggestion.length > 0 && (
        <p className="mt-2 text-muted-foreground">No matching JobTread line: {report.noSuggestion.join(", ")}.</p>
      )}
      {(report.cancelled?.length ?? 0) > 0 && (
        <p className="mt-1 text-muted-foreground">Cancelled, skipped: {report.cancelled!.join(", ")}.</p>
      )}
      {report.kept.length > 0 && (
        <p className="mt-1 text-muted-foreground">Already linked, left as they were: {report.kept.join(", ")}.</p>
      )}
    </div>
  );
}
