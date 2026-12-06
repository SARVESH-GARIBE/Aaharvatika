import { Link } from "react-router";
import { linkClass } from "../components/ui/styles";

export function NotFound({ message = "This page does not exist." }: { message?: string }) {
  return (
    <div className="mx-auto max-w-md px-6 py-16 text-center">
      <p aria-hidden="true" className="text-5xl font-semibold tracking-tight text-brand-600">
        404
      </p>
      <h1 className="mt-3 text-xl font-semibold">Not found</h1>
      <p className="mt-2 text-slate-600">{message}</p>
      <Link to="/" className={`mt-5 inline-block ${linkClass}`}>
        Go to the start
      </Link>
    </div>
  );
}
