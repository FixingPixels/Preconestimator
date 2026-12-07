import { useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { AlertTriangle, ArrowLeft, ChevronDown, FileText, Loader2, Trash2, Upload } from "lucide-react";
import type { BidView, DocumentView, PackageDetail } from "@shared/api";
import { api, useApi, formatDate, formatMoney, versusBudget } from "../lib/api";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Label } from "../components/ui/label";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/ui/collapsible";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";
import { PackageBudgetCard } from "../components/Budget";

const selectClass =
  "border-input h-9 w-full rounded-md border bg-input-background px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

const inProgress = (d: DocumentView) => d.extractionStatus === "pending" || d.extractionStatus === "extracting";

function statusLabel(d: DocumentView): string {
  switch (d.extractionStatus) {
    case "pending":
      return "Waiting to be read";
    case "extracting":
      return "Claude is reading it…";
    case "failed":
      return "Couldn't read it";
    default:
      return "Read";
  }
}

function UploadCard({ pkg, onUploaded }: { pkg: PackageDetail; onUploaded: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [vendorId, setVendorId] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    const out: string[] = [];
    for (const file of Array.from(files)) {
      const form = new FormData();
      form.append("file", file);
      if (vendorId) form.append("vendorId", vendorId);
      try {
        const res = await api<{ duplicate: boolean }>(`/api/packages/${pkg.package.id}/documents`, {
          method: "POST",
          body: form,
        });
        if (res.duplicate) out.push(`${file.name}: already uploaded to this package.`);
      } catch (err) {
        out.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    setMessages(out);
    setBusy(false);
    if (input.current) input.current.value = "";
    onUploaded();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Add a bid</CardTitle>
        <CardDescription>
          Upload the vendor's PDF. Claude reads it in the background, usually in under a minute. The file is only kept
          until it has been read.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <div className="space-y-1">
          <Label htmlFor="vendor">Vendor</Label>
          <select id="vendor" className={selectClass} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">Work it out from the PDF</option>
            {pkg.vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <input
            ref={input}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            className="hidden"
            onChange={(e) => upload(e.target.files)}
          />
          <Button onClick={() => input.current?.click()} disabled={busy} className="w-full sm:w-auto">
            {busy ? <Loader2 className="animate-spin" /> : <Upload />} Upload PDF
          </Button>
        </div>
        {messages.map((m) => (
          <p key={m} className="text-sm text-amber-700 sm:col-span-2">
            {m}
          </p>
        ))}
      </CardContent>
    </Card>
  );
}

/** A destructive action behind a confirmation dialog. */
function ConfirmDelete({
  label,
  title,
  description,
  onConfirm,
  size = "sm",
}: {
  label: string;
  title: string;
  description: string;
  onConfirm: () => Promise<void>;
  size?: "sm" | "default";
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AlertDialog onOpenChange={() => setError(null)}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size={size} className="text-destructive hover:text-destructive">
          <Trash2 /> {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className="bg-destructive text-white hover:bg-destructive/90"
            onClick={async (e) => {
              // Keep the dialog open until the delete succeeds, so errors can be shown.
              e.preventDefault();
              setBusy(true);
              try {
                await onConfirm();
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Deleting…" : label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function PendingList({
  docs,
  onRetry,
  onDelete,
}: {
  docs: DocumentView[];
  onRetry: (id: number) => void;
  onDelete: (id: number) => Promise<void>;
}) {
  if (!docs.length) return null;
  return (
    <Card>
      <CardContent className="divide-y pt-2">
        {docs.map((d) => (
          <div key={d.id} className="flex flex-wrap items-center gap-3 py-3">
            {inProgress(d) ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            ) : (
              <AlertTriangle className="size-4 text-destructive" />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{d.fileName}</p>
              <p
                className={`text-xs ${d.extractionStatus === "failed" ? "text-destructive" : "text-muted-foreground"}`}
              >
                {statusLabel(d)}
                {d.error ? `: ${d.error}` : ""}
              </p>
            </div>
            {d.canRetry && (
              <Button variant="outline" size="sm" onClick={() => onRetry(d.id)}>
                Try again
              </Button>
            )}
            {d.extractionStatus !== "extracting" && (
              <ConfirmDelete
                label="Remove"
                title={`Remove ${d.fileName}?`}
                description="The upload is removed from this package. Nothing in Drive or JobTread is changed."
                onConfirm={() => onDelete(d.id)}
              />
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** Bids side by side: the at-a-glance comparison. */
function Comparison({ pkg }: { pkg: PackageDetail }) {
  const bids = pkg.bids;
  const budget = pkg.package.budgetCost;
  const low = Math.min(...bids.filter((b) => b.bidAmount !== null).map((b) => b.bidAmount!));
  const rows: Array<{ label: string; cell: (b: BidView) => React.ReactNode }> = [
    {
      label: "Base bid",
      cell: (b) => (
        <span className={`font-semibold tabular-nums ${b.bidAmount === low ? "text-green-700" : ""}`}>
          {formatMoney(b.bidAmount, true)}
        </span>
      ),
    },
    {
      label: "Against budget",
      cell: (b) => {
        const vs = versusBudget(b.bidAmount, budget);
        return vs ? <span className={vs.over ? "text-destructive" : "text-green-700"}>{vs.text}</span> : "—";
      },
    },
    {
      label: "Options",
      cell: (b) => {
        const opts = b.lines.filter((l) => l.kind === "addon" || l.kind === "alternate");
        return opts.length
          ? opts.map((o, i) => (
              <p key={i} className="text-xs">
                {o.variant}: {formatMoney(o.extendedPrice)}
              </p>
            ))
          : "—";
      },
    },
    { label: "Quote", cell: (b) => b.document?.quoteNumber ?? "—" },
    {
      label: "Dated",
      cell: (b) =>
        b.document?.quoteDate ? formatDate(b.document.quoteDate) : <span className="text-destructive">No date</span>,
    },
    {
      label: "Valid until",
      cell: (b) => (b.document?.validUntil ? formatDate(b.document.validUntil) : (b.document?.validityTerms ?? "—")),
    },
    { label: "Scope lines", cell: (b) => b.lines.filter((l) => l.kind === "base").length },
    {
      label: "COI expires",
      cell: (b) => {
        if (!b.inJobTread) return <span className="text-amber-700">Not in JobTread</span>;
        if (!b.coiExpires) return <span className="text-amber-700">Not on file</span>;
        const days = (new Date(`${b.coiExpires}T12:00:00`).getTime() - Date.now()) / 86_400_000;
        if (days < 0) return <span className="text-destructive">Expired {formatDate(b.coiExpires)}</span>;
        return <span className={days <= 30 ? "text-amber-700" : ""}>{formatDate(b.coiExpires)}</span>;
      },
    },
    {
      label: "Flags",
      cell: (b) =>
        b.document?.warnings.length ? (
          <Badge variant="outline" className="border-amber-300 text-amber-800">
            {b.document.warnings.length} to check
          </Badge>
        ) : (
          "—"
        ),
    },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Comparison</CardTitle>
        <CardDescription>As submitted, before leveling. Lowest base bid in green.</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-36 pl-6" />
              {bids.map((b) => (
                <TableHead key={b.id} className="min-w-44 align-bottom">
                  <span className="font-semibold text-foreground">{b.vendorName}</span>
                  <p className="text-xs font-normal">{b.bidCode}</p>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.label}>
                <TableCell className="pl-6 text-xs text-muted-foreground">{r.label}</TableCell>
                {bids.map((b) => (
                  <TableCell key={b.id} className="align-top text-sm whitespace-normal">
                    {r.cell(b)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function BidDetail({ bid, onDelete }: { bid: BidView; onDelete: (id: number) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const variants = [...new Set(bid.lines.map((l) => l.variant))];
  const doc = bid.document;

  return (
    <Card>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <button className="flex w-full items-center gap-3 px-6 py-4 text-left">
            <FileText className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{bid.vendorName}</p>
              <p className="truncate text-xs text-muted-foreground">
                {bid.bidCode}
                {doc ? ` · ${doc.fileName}` : ""}
                {bid.contactName ? ` · ${bid.contactName}` : ""}
              </p>
            </div>
            <span className="font-semibold tabular-nums">{formatMoney(bid.bidAmount, true)}</span>
            <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="space-y-5 border-t pt-4">
            {doc && doc.warnings.length > 0 && (
              <div className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <p className="mb-1 font-medium">To check</p>
                <ul className="list-disc space-y-1 pl-5">
                  {doc.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {variants.map((v) => (
              <div key={v}>
                <p className="mb-1 text-sm font-medium">{v === "Base" ? "Base bid" : `Option: ${v}`}</p>
                <div className="-mx-6 overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="pl-6">Area</TableHead>
                        <TableHead>Item</TableHead>
                        <TableHead>Spec</TableHead>
                        <TableHead className="text-right">Qty</TableHead>
                        <TableHead className="pr-6 text-right">Price</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bid.lines
                        .filter((l) => l.variant === v)
                        .flatMap((l, i, arr) => [
                          // A heading row wherever the bid's section changes.
                          ...(l.section && l.section !== arr[i - 1]?.section
                            ? [
                                <TableRow key={`s${i}`} className="bg-muted/50 hover:bg-muted/50">
                                  <TableCell
                                    colSpan={5}
                                    className="pl-6 text-xs font-medium text-muted-foreground whitespace-normal"
                                  >
                                    {l.section}
                                  </TableCell>
                                </TableRow>,
                              ]
                            : []),
                          <TableRow key={i}>
                            <TableCell className="pl-6 align-top text-sm whitespace-normal">{l.area ?? "—"}</TableCell>
                            <TableCell className="align-top text-sm whitespace-normal">{l.description}</TableCell>
                            <TableCell className="align-top text-sm whitespace-nowrap">
                              {[l.spec, l.thickness].filter(Boolean).join(" · ") || "—"}
                            </TableCell>
                            <TableCell className="text-right align-top tabular-nums whitespace-nowrap">
                              {l.quantity !== null ? `${l.quantity.toLocaleString()} ${l.unit ?? ""}` : "—"}
                            </TableCell>
                            <TableCell className="pr-6 text-right align-top tabular-nums">
                              {formatMoney(l.extendedPrice, true)}
                            </TableCell>
                          </TableRow>,
                        ])}
                    </TableBody>
                  </Table>
                </div>
              </div>
            ))}

            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              {bid.inclusions.length > 0 && (
                <div>
                  <dt className="text-xs text-muted-foreground">Included</dt>
                  <dd>
                    <ul className="list-disc pl-5">
                      {bid.inclusions.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                  </dd>
                </div>
              )}
              {bid.exclusions.length > 0 && (
                <div>
                  <dt className="text-xs text-muted-foreground">Excluded</dt>
                  <dd>
                    <ul className="list-disc pl-5">
                      {bid.exclusions.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                  </dd>
                </div>
              )}
              {bid.paymentTerms && (
                <div>
                  <dt className="text-xs text-muted-foreground">Payment terms</dt>
                  <dd>{bid.paymentTerms}</dd>
                </div>
              )}
              {bid.addressedTo && (
                <div>
                  <dt className="text-xs text-muted-foreground">Addressed to</dt>
                  <dd>{bid.addressedTo}</dd>
                </div>
              )}
            </dl>

            <div className="flex justify-end border-t pt-4">
              <ConfirmDelete
                label="Delete bid"
                title={`Delete ${bid.vendorName}'s bid (${bid.bidCode})?`}
                description="It is removed from this package and the comparison, with its lines and uploaded files. The vendor's PDF in Drive and anything in JobTread are not changed. You can upload it again later."
                onConfirm={() => onDelete(bid.id)}
              />
            </div>
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

export function PackagePage() {
  const { id } = useParams();
  const [poll, setPoll] = useState(false);
  const { data, error, reload } = useApi<PackageDetail>(`/api/packages/${id}`, poll ? 4000 : undefined);

  // Poll while any upload is still being read.
  const busy = Boolean(data?.pending.some(inProgress));
  if (busy !== poll) setPoll(busy);

  async function retry(docId: number) {
    await api(`/api/documents/${docId}/retry`, { method: "POST" });
    await reload();
  }

  // Errors propagate to the confirmation dialog, which shows them.
  async function deleteBid(bidId: number) {
    await api(`/api/bids/${bidId}`, { method: "DELETE" });
    await reload();
  }

  async function deleteUpload(docId: number) {
    await api(`/api/documents/${docId}`, { method: "DELETE" });
    await reload();
  }

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data) return null;
  const p = data.package;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/jobs/${p.jobId}`}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> {p.jobName}
        </Link>
        <div className="mt-2 flex flex-wrap items-baseline gap-x-3">
          <h1 className="text-xl font-semibold">{p.trade}</h1>
          <span className="text-sm text-muted-foreground">{p.packageCode}</span>
          {p.status === "cancelled" && (
            <span className="rounded border border-destructive/40 px-1.5 text-xs text-destructive">
              Cancelled in Airtable
            </span>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {[
            p.budgetCost !== null ? `Budget ${formatMoney(p.budgetCost)} at cost` : "",
            p.dueDate ? `Bids due ${formatDate(p.dueDate)}` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {p.scopeSummary && <p className="mt-1 max-w-3xl text-sm">{p.scopeSummary}</p>}
      </div>

      <PackageBudgetCard pkg={data} onSaved={reload} />
      <UploadCard pkg={data} onUploaded={reload} />
      <PendingList docs={data.pending} onRetry={retry} onDelete={deleteUpload} />

      {data.bids.length > 0 && (
        <>
          <Comparison pkg={data} />
          <div className="space-y-3">
            {data.bids.map((b) => (
              <BidDetail key={b.id} bid={b} onDelete={deleteBid} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
