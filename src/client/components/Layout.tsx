import { NavLink, Outlet } from "react-router";
import { HardHat, LogOut } from "lucide-react";
import type { Me } from "@shared/api";
import { api, useApi } from "../lib/api";
import { Button } from "./ui/button";
import { cn } from "./ui/utils";

const nav = [
  { to: "/", label: "Jobs", end: true },
  { to: "/system", label: "System", end: false },
];

export function Layout() {
  const { data: me } = useApi<Me>("/api/me");

  async function signOut() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    window.location.assign("/login");
  }

  if (!me) return <div className="min-h-screen bg-background" />;

  return (
    <div className="min-h-screen bg-muted/40">
      <header className="border-b bg-background">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:gap-6 sm:px-6">
          <div className="flex items-center gap-2">
            <HardHat className="size-5" />
            <span className="whitespace-nowrap font-semibold">Larkin Bids</span>
          </div>
          <nav className="flex gap-1">
            {nav.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    "rounded-md px-3 py-1.5 text-sm font-medium",
                    isActive ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden text-sm text-muted-foreground sm:inline">{me.email}</span>
            <Button variant="ghost" size="sm" onClick={signOut}>
              <LogOut /> Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}
