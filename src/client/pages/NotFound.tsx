import { Link } from "react-router";

export function NotFoundPage() {
  return (
    <div className="py-20 text-center">
      <p className="text-lg font-medium">Page not found</p>
      <Link to="/" className="text-sm text-muted-foreground underline">
        Back to jobs
      </Link>
    </div>
  );
}
