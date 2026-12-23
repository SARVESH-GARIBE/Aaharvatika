import { changePasswordSchema, updateProfileSchema } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { BellIcon, SettingsIcon, ShieldIcon, SlidersIcon, UsersIcon, WalletIcon } from "../../components/ui/icons";
import { PageHeader } from "../../components/ui/PageHeader";
import { PasswordInput } from "../../components/ui/PasswordInput";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, fieldErrorClass, hintClass, inputClass, labelClass, linkClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { changePassword, getProfile, updateProfile } from "../../features/auth/auth.api";
import { useMe } from "../../features/auth/auth.hooks";
import { useDemoImportStatus } from "../../features/demo-import/demo-import.api";
import { UpiSettings } from "../../features/upi/UpiSettings";
import { useMessProfile } from "../../features/mess/mess.queries";
import { describeError } from "../../lib/errors";
import { ME_KEY } from "../../lib/query-client";
import { useMess } from "../../routes/mess-context";
import { CityPicker } from "./SetupPages";

const PROFILE_KEY = ["profile"] as const;

/** The messwala's own details, the mess's details and where each setting lives. Only server-supported fields are editable. */
export function ProfilePage() {
  const { membership } = useMess();
  const me = useMe().data;
  const demo = me?.demo === true;
  const base = `/m/${encodeURIComponent(membership.messId)}`;
  const demoImport = useDemoImportStatus(membership.messId).data;
  const profile = useQuery({ queryKey: PROFILE_KEY, queryFn: () => getProfile() });
  const mess = useMessProfile(membership.messId);
  const suspended = membership.messStatus === "SUSPENDED";
  const name = profile.data?.name ?? me?.user.name ?? "";

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Profile & Settings" />

      <div className={`${cardClass} overflow-hidden`}>
        <div aria-hidden="true" className="h-1.5 bg-brand-600" />
        <div className="flex items-center gap-4 p-4 sm:p-5">
          <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-full bg-brand-600 text-lg font-semibold text-white ring-4 ring-brand-50 sm:size-16 sm:text-xl">
            {initials(name)}
          </span>
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold text-charcoal">{name}</p>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600">
              <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700">Messwala</span>
              <span className="min-w-0 break-words">{membership.messName}</span>
            </div>
          </div>
        </div>
      </div>

      {demo ? (
        <Alert tone="info" title="Demo account">
          This shared account is read-only: you can look at every setting, but nothing can be saved.
        </Alert>
      ) : null}

      <Section title="Personal details" icon={UsersIcon} description="Who you are in Aaharvatika.">
        {profile.isPending ? (
          <ListSkeleton label="Loading your details…" rows={2} />
        ) : profile.isError ? (
          <Failure error={profile.error} retry={() => void profile.refetch()} />
        ) : (
          <>
            <NameForm saved={profile.data.name} disabled={demo} />
            <ReadOnly
              rows={[
                ["Email", profile.data.email ?? "Not set"],
                ["Phone", profile.data.phone ?? "Not set"],
              ]}
              note="Your sign-in email and phone cannot be changed here. Profile photos are not supported yet."
            />
          </>
        )}
      </Section>

      <Section title="Mess details" icon={SettingsIcon} description="The mess you manage.">
        {mess.isPending ? (
          <ListSkeleton label="Loading the mess details…" rows={2} />
        ) : mess.isError ? (
          <Failure error={mess.error} retry={() => void mess.refetch()} />
        ) : (
          <>
            {suspended || demo ? null : <CityPicker messId={membership.messId} />}
            <ReadOnly
              rows={[
                ["Mess name", mess.data.name],
                ["Status", mess.data.status.charAt(0) + mess.data.status.slice(1).toLowerCase()],
                ["Time zone", mess.data.timeZone],
                ...(suspended || demo ? [["City", mess.data.city ?? "Not set"] as [string, string]] : []),
              ]}
              note="A street address and contact number for the mess are not stored yet. The name cannot be changed here."
            />
          </>
        )}
      </Section>

      <Section title="UPI payments" icon={WalletIcon} description="Students scan a QR code and pay you directly. Aaharvatika never holds their money.">
        {suspended ? <p className="text-sm text-slate-600">This mess is suspended.</p> : <UpiSettings messId={membership.messId} disabled={demo} />}
      </Section>

      <Section title="Security" icon={ShieldIcon} description="Changing your password signs out your other devices.">
        <PasswordForm disabled={demo} />
      </Section>

      <Section title="Notification preferences" icon={BellIcon} description="There are no notification settings yet: every notification for the mess is shown.">
        <Link to={`${base}/notifications`} className={`${linkClass} inline-block text-sm`}>
          Open notifications
        </Link>
      </Section>

      <Section title="Account and operational preferences" icon={SlidersIcon} description="Each setting is edited on its own page.">
        <ul className="grid gap-2 sm:grid-cols-2">
          {[
            ["setup", "Mess setup", "Meal types, service times and time zone"],
            ["whatsapp", "WhatsApp", "Connect your mess's own WhatsApp number"],
            ["menus/templates", "Menu templates", "Weekly menus and the default template"],
            ["closures", "Closures and holidays", "Days and meals when the mess is closed"],
            ["billing/policy", "Billing policy", "Skip and closure credits"],
          ].map(([path, label, what]) => (
            <li key={path}>
              <Link to={`${base}/${path}`} className="block h-full rounded-xl border border-line px-3.5 py-3 text-sm transition-colors hover:border-brand-600 hover:bg-brand-50">
                <span className="block font-medium text-brand-700">{label}</span>
                <span className="block text-slate-600">{what}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
      {demoImport?.enabled && demoImport.eligible && !demo ? (
        <Section title="Demo data" icon={SlidersIcon} description="Fill this demo mess from the fictional demo PDF. Nothing is sent to anyone.">
          <Link to={`${base}/demo-import`} className="inline-flex min-h-11 items-center rounded-xl bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">
            Import Demo Data (PDF)
          </Link>
        </Section>
      ) : null}
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

function Section({ title, description, icon: Icon, children }: { title: string; description: string; icon: (p: { className?: string }) => ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className={`${cardClass} p-4 sm:p-6`}>
      <div className="mb-4 flex items-start gap-3 border-b border-line pb-4">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-700">
          <Icon className="size-[1.15rem]" />
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-charcoal">{title}</h2>
          <p className="text-sm text-slate-600">{description}</p>
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/** Values that cannot be edited here: a tinted, dashed panel, so they never look like form fields. */
function ReadOnly({ rows, note }: { rows: [string, string][]; note: string }) {
  return (
    <div className="rounded-xl border border-dashed border-line-strong bg-canvas p-3.5">
      <p className="mb-2 text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase">Read only</p>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        {rows.map(([term, value]) => (
          <div key={term} className="min-w-0">
            <dt className="text-slate-500">{term}</dt>
            <dd className="font-medium break-words text-charcoal">{value}</dd>
          </div>
        ))}
      </dl>
      <p className={hintClass}>{note}</p>
    </div>
  );
}

function Failure({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="space-y-2">
      <Alert tone="error">{describeError(error).message}</Alert>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

function NameForm({ saved, disabled }: { saved: string; disabled: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(saved);
  const [invalid, setInvalid] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: updateProfile,
    onSuccess: (profile) => {
      client.setQueryData(PROFILE_KEY, profile);
      setName(profile.name);
      void client.invalidateQueries({ queryKey: ME_KEY }); // the sidebar shows the name
      toast.show("success", "Your name was saved.");
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = updateProfileSchema.safeParse({ name });
    setInvalid(parsed.success ? null : (parsed.error.issues[0]?.message ?? "Enter your name"));
    if (parsed.success) save.mutate(parsed.data);
  }

  return (
    <form noValidate onSubmit={submit} className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <label htmlFor="profile-name" className={labelClass}>
            Name
          </label>
          <input id="profile-name" autoComplete="name" value={name} disabled={disabled} onChange={(e) => setName(e.target.value)} aria-invalid={invalid ? true : undefined} className={inputClass} />
        </div>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={disabled || name.trim() === saved} className="w-full sm:w-auto">
          Save name
        </Button>
      </div>
      {invalid ? <p className={fieldErrorClass}>{invalid}</p> : null}
      {name.trim() !== saved && !save.isPending ? (
        <p className="text-xs font-medium text-brand-700">Unsaved changes</p>
      ) : save.isSuccess ? (
        <p className="text-xs font-medium text-success-900">Saved</p>
      ) : null}
      {save.isError ? <Alert tone="error">{describeError(save.error).message}</Alert> : null}
    </form>
  );
}

const EMPTY = { currentPassword: "", newPassword: "", confirm: "" };

function PasswordForm({ disabled }: { disabled: boolean }) {
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState<Partial<typeof EMPTY>>({});
  const save = useMutation({
    mutationFn: changePassword,
    onSuccess: () => setValues(EMPTY),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = changePasswordSchema.safeParse(values);
    const next: Partial<typeof EMPTY> = {};
    if (!parsed.success) for (const issue of parsed.error.issues) next[issue.path[0] as keyof typeof EMPTY] ??= issue.message;
    if (values.newPassword !== values.confirm) next.confirm = "The two new passwords do not match";
    setErrors(next);
    if (parsed.success && !next.confirm) save.mutate(parsed.data);
  }

  const field = (key: keyof typeof EMPTY, label: string, autoComplete: string) => (
    <div>
      <label htmlFor={`password-${key}`} className={labelClass}>
        {label}
      </label>
      <PasswordInput id={`password-${key}`} autoComplete={autoComplete} value={values[key]} disabled={disabled} onChange={(e) => (save.isSuccess || save.isError ? save.reset() : undefined, setValues({ ...values, [key]: e.target.value }))} aria-invalid={errors[key] ? true : undefined} />
      {errors[key] ? <p className={fieldErrorClass}>{errors[key]}</p> : null}
    </div>
  );

  return (
    <form noValidate onSubmit={submit} className="max-w-sm space-y-3">
      {field("currentPassword", "Current password", "current-password")}
      {field("newPassword", "New password", "new-password")}
      {field("confirm", "Repeat new password", "new-password")}
      {save.isError ? <Alert tone="error">{describeError(save.error).message}</Alert> : null}
      {save.isSuccess ? <p className="text-sm font-medium text-success-900">Password changed. Other devices were signed out.</p> : null}
      <Button type="submit" variant="primary" loading={save.isPending} disabled={disabled} className="w-full sm:w-auto">
        Change password
      </Button>
    </form>
  );
}
