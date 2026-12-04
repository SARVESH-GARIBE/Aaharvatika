import { Link } from "react-router";

export function NotFound({ message = "This page does not exist." }: { message?: string }) {
  return (
    <div className="mx-auto max-w-md p-8 text-center">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="mt-2 text-slate-600">{message}</p>
      <Link to="/" className="mt-4 inline-block text-emerald-800 underline">
        Go to the start
      </Link>
    </div>
  );
}
