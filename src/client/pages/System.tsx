import { useState } from "react";
import { CheckCircle2, CircleDashed, RefreshCw, AlertTriangle } from "lucide-react";
import type { IntegrationKey, SystemStatus, TestResult } from "@shared/api";
import { api, useApi, formatDateTime, minutesAgo } from "../lib/api";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

const integrations: Array<{ key: IntegrationKey; name: string; purpose: string; testable: boolean }> = [
  { key: "googleSignIn", name: "Google sign-in", purpose: "Sign-in for @larkinbuilders.com accounts", testable: false },
  { key: "googleWorkspace", name: "Gmail, Drive & Sheets", purpose: "Bid inbox, Bid Responses filing, Bid Tracker", testable: true },
  { key: "jobtread", name: "JobTread", purpose: "Jobs, vendors, budgets, awards", testable: true },
  { key: "claude", name: "Claude", purpose: "Reading bid PDFs, scope mapping, trade checks", testable: true },
];

function IntegrationRow({ name, purpose, configured, testKey }: { name: string; purpose: string; configured: boolean; testKey?: string }) {
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function test() {
    setBusy(true);
    try {
      setResult(await api<TestResult>(`/api/integrations/${testKey}/test`, { method: "POST" }));
    } catch (err) {
      setResult({ ok: false, detail: null, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-start gap-3 border-b py-3 last:border-0">
      {configured ? (
        <CheckCircle2 className="mt-0.5 size-4 text-green-600" />
      ) : (
        <CircleDashed className="mt-0.5 size-4 text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{name}</p>
        <p className="text-xs text-muted-foreground">{purpose}</p>
        {result && (
          <p className={`mt-1 text-xs ${result.ok ? "text-green-700" : "text-destructive"}`}>
            {result.ok ? `Connected: ${Object.values(result.detail ?? {}).join(", ")}` : result.error}
          </p>
        )}
      </div>
      {configured ? (
        testKey && (
          <Button variant="outline" size="sm" onClick={test} disabled={busy}>
            {busy ? "Testing…" : "Test"}
          </Button>
        )
      ) : (
        <Badge variant="outline">Not configured</Badge>
      )}
    </div>
  );
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "failed") return "destructive";
  if (status === "done") return "secondary";
  if (status === "running") return "default";
  return "outline";
}

export function SystemPage() {
  const { data, error, reload, loading } = useApi<SystemStatus>("/api/system");

  async function ping() {
    await api("/api/system/ping", { method: "POST" });
    await reload();
  }

  async function retryTask(id: number) {
    await api(`/api/system/tasks/${id}/retry`, { method: "POST" });
    await reload();
  }

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data) return null;

  const age = minutesAgo(data.cron.lastRunAt);
  const cronHealthy = age !== null && age <= 3;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">System</h1>
          <p className="text-sm text-muted-foreground">Connections, scheduled jobs and background tasks.</p>
        </div>
        <Button variant="outline" size="sm" onClick={reload} disabled={loading}>
          <RefreshCw /> Refresh
        </Button>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Connections</CardTitle>
            <CardDescription>Credentials are set as Velocity environment variables.</CardDescription>
          </CardHeader>
          <CardContent>
            {integrations.map((i) => (
              <IntegrationRow
                key={i.key}
                name={i.name}
                purpose={i.purpose}
                configured={data.integrations[i.key]}
                testKey={i.testable ? i.key : undefined}
              />
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Background tasks</CardTitle>
            <CardDescription>The app works through queued and scheduled tasks every minute.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {cronHealthy ? (
              <p className="flex items-center gap-2 text-sm text-green-700">
                <CheckCircle2 className="size-4" /> Last run {age === 0 ? "under a minute" : `${age} min`} ago
              </p>
            ) : (
              <p className="flex items-center gap-2 text-sm text-amber-700">
                <AlertTriangle className="size-4" />
                {age === null
                  ? "Background tasks haven't run yet. They start a few seconds after the app starts."
                  : `No task run for ${age} minutes. Check the app logs.`}
              </p>
            )}
            {data.cron.lastError && <p className="text-xs text-destructive">{data.cron.lastError.split("\n")[0]}</p>}
            <div className="flex flex-wrap gap-2 text-xs">
              {["queued", "running", "done", "failed"].map((s) => (
                <Badge key={s} variant={data.tasks.counts[s] ? statusVariant(s) : "outline"}>
                  {s}: {data.tasks.counts[s] ?? 0}
                </Badge>
              ))}
            </div>
            <div className="space-y-1 text-xs text-muted-foreground">
              {data.schedules.map((s) => (
                <p key={s.type}>
                  <span className="font-mono">{s.type}</span> · {s.when}
                </p>
              ))}
            </div>
            <Button variant="outline" size="sm" onClick={ping}>
              Queue a test task
            </Button>
          </CardContent>
        </Card>
      </div>

      {data.tasks.failed.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Failed tasks</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Task</TableHead>
                  <TableHead>Attempts</TableHead>
                  <TableHead>Error</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.tasks.failed.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="font-mono text-xs">{t.type}</TableCell>
                    <TableCell>{t.attempts}</TableCell>
                    <TableCell className="max-w-md truncate text-xs text-destructive">{t.lastError?.split("\n")[0]}</TableCell>
                    <TableCell className="text-xs">{formatDateTime(t.finishedAt)}</TableCell>
                    <TableCell>
                      <Button variant="outline" size="sm" onClick={() => retryTask(t.id)}>
                        Retry
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent tasks</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Task</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Queued</TableHead>
                <TableHead>Finished</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.tasks.recent.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-sm text-muted-foreground">
                    No tasks yet
                  </TableCell>
                </TableRow>
              )}
              {data.tasks.recent.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="font-mono text-xs">{t.type}</TableCell>
                  <TableCell>
                    <Badge variant={statusVariant(t.status)}>{t.status}</Badge>
                  </TableCell>
                  <TableCell className="text-xs">{formatDateTime(t.createdAt)}</TableCell>
                  <TableCell className="text-xs">{formatDateTime(t.finishedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
