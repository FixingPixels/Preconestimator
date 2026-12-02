import { useSearchParams } from "react-router";
import { HardHat } from "lucide-react";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";

const errors: Record<string, string> = {
  domain: "Use your @larkinbuilders.com Google account.",
  state: "The sign-in link expired. Try again.",
  google: "Google sign-in failed. Try again.",
  access_denied: "Sign-in was cancelled.",
};

export function LoginPage() {
  const [params] = useSearchParams();
  const error = params.get("error");

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="text-center">
          <HardHat className="mx-auto mb-2 size-8" />
          <CardTitle>Larkin Bids</CardTitle>
          <CardDescription>Bid leveling for Larkin Builders</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {error && (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {errors[error] ?? "Sign-in failed."}
            </p>
          )}
          <Button className="w-full" asChild>
            <a href="/auth/login">Sign in with Google</a>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
