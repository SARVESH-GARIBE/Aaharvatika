import { useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { inputClass } from "../../components/ui/styles";

/**
 * Header search: a quick way into the students list, filtered by name or phone (the list's own `q` filter,
 * so it shows exactly what typing there would). Only shown to roles that may view students.
 */
export function HeaderSearch({ base }: { base: string }) {
  const [text, setText] = useState("");
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // The students list has its own search box; a second one beside it would only be clutter.
  if (pathname === `${base}/students`) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const q = text.trim();
    if (!q) return;
    void navigate(`${base}/students?q=${encodeURIComponent(q)}`);
    setText("");
  }

  return (
    <form role="search" onSubmit={submit} className="hidden min-w-0 max-w-sm flex-1 md:block">
      <label htmlFor="header-search" className="sr-only">
        Find a student by name or phone
      </label>
      <input
        id="header-search"
        type="search"
        value={text}
        maxLength={100}
        autoComplete="off"
        placeholder="Find a student…"
        onChange={(event) => setText(event.target.value)}
        className={`${inputClass} min-h-11 rounded-full border-[#e7ddd0] bg-white py-2 pl-4.5`}
      />
    </form>
  );
}
