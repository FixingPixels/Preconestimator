import { useCallback, useEffect, useState } from "react";

export class UnauthorizedError extends Error {}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { Accept: "application/json", ...(init?.headers ?? {}) },
  });
  if (res.status === 401) throw new UnauthorizedError();
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

export function sendJson<T>(path: string, method: "POST" | "PATCH" | "PUT", body: unknown): Promise<T> {
  return api<T>(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

/**
 * Load JSON from the API; sends the browser to /login when the session has
 * expired. `pollMs` reloads quietly on an interval while it is set.
 */
export function useApi<T>(path: string, pollMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        window.location.assign("/login");
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!pollMs) return;
    const t = setInterval(async () => {
      try {
        setData(await api<T>(path));
      } catch {
        /* keep the last good data; the next poll retries */
      }
    }, pollMs);
    return () => clearInterval(t);
  }, [path, pollMs]);

  return { data, error, loading, reload };
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function minutesAgo(iso: string | null): number | null {
  return iso ? Math.round((Date.now() - new Date(iso).getTime()) / 60_000) : null;
}

export function formatMoney(n: number | null | undefined, cents = false): string {
  if (n === null || n === undefined) return "—";
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });
}

/** "+$2,791 (+43%)" against a budget, or null when either side is missing. */
export function versusBudget(amount: number | null, budget: number | null): { text: string; over: boolean } | null {
  if (amount === null || budget === null || budget === 0) return null;
  const diff = amount - budget;
  const pct = Math.round((diff / budget) * 100);
  const sign = diff >= 0 ? "+" : "−";
  return { text: `${sign}${formatMoney(Math.abs(diff))} (${sign}${Math.abs(pct)}%)`, over: diff > 0 };
}

/** Default CSI division per JobTread trade, for new package IDs (editable). */
export const TRADE_DIVISIONS: Record<string, string> = {
  Concrete: "03", Foundation: "03", Masonry: "04", Framing: "06", Carpentry: "06", Cabinets: "06",
  Insulation: "07", Roofing: "07", Siding: "07", Gutters: "07", "Windows & Doors": "08", Doors: "08", Windows: "08",
  Drywall: "09", Painting: "09", Flooring: "09", Tile: "09", Appliances: "11", Countertops: "12",
  Plumbing: "22", HVAC: "23", Electrical: "26", Excavation: "31", "Site Work": "31", Landscaping: "32",
};
