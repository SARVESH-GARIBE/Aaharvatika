import { changePasswordSchema, updateProfileSchema } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { BellIcon, BookIcon, CalendarIcon, ChatIcon, HomeIcon, ReceiptIcon, ShieldIcon, SlidersIcon, UsersIcon, WalletIcon } from "../../components/ui/icons";
import { PasswordInput } from "../../components/ui/PasswordInput";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { fieldErrorClass, inputClass, labelClass } from "../../components/ui/styles";
import { useToast } from "../../components/ui/Toast";
import { changePassword, getProfile, updateProfile } from "../../features/auth/auth.api";
import { useMe } from "../../features/auth/auth.hooks";
import { BillingHeader, Panel } from "../../features/billing/look";
import { unreadOf, useNotifications } from "../../features/notifications/notifications.queries";
import { UpiSettings, useUpiSettings } from "../../features/upi/UpiSettings";
import { useMessProfile } from "../../features/mess/mess.queries";
import { describeError } from "../../lib/errors";
import { ME_KEY } from "../../lib/query-client";
import { useMess } from "../../routes/mess-context";
import { CityPicker } from "./SetupPages";

const PROFILE_KEY = ["profile"] as const;

const TABS = [
  { id: "account", label: "Account", icon: UsersIcon },
  { id: "mess", label: "Mess", icon: HomeIcon },
  { id: "upi", label: "UPI payments", icon: WalletIcon },
  { id: "security", label: "Security", icon: ShieldIcon },
] as const;
type Tab = (typeof TABS)[number]["id"];

const MORE = [
  ["setup", "Mess setup", "Meals, service times, default menu", SlidersIcon, "bg-brand-50 text-brand-700"],
  ["whatsapp", "WhatsApp", "Your mess's own number", ChatIcon, "bg-[#eef0f7] text-[#3b4a7a]"],
  ["menus/templates", "Menu templates", "Weekly menus to start from", BookIcon, "bg-[#fdf6e9] text-[#845a15]"],
  ["closures", "Closures and holidays", "When the mess is closed", CalendarIcon, "bg-[#fdf6e9] text-[#845a15]"],
  ["billing/policy", "Billing policy", "Skip and closure credits", ReceiptIcon, "bg-[#e3efe0] text-[#3f6b3a]"],
  ["staff", "Staff", "Who can sign in", UsersIcon, "bg-[#f3ece2] text-[#5b4636]"],
] as const;

/** The messwala's own details, the mess's details and where each setting lives. Only server-supported fields are editable. */
export function ProfilePage() {
  const { membership } = useMess();
  const me = useMe().data;
  const demo = me?.demo === true;
  const base = `/m/${encodeURIComponent(membership.messId)}`;
  const profile = useQuery({ queryKey: PROFILE_KEY, queryFn: () => getProfile() });
  const mess = useMessProfile(membership.messId);
  const suspended = membership.messStatus === "SUSPENDED";
  const upi = useUpiSettings(membership.messId, !suspended);
  const notifications = useNotifications(membership.messId);
  const unread = unreadOf(notifications.data);
  const name = profile.data?.name ?? me?.user.name ?? "";
  const status = mess.data?.status ?? membership.messStatus;
  // The open tab lives in the address (?tab=), so a refresh or a shared link opens the same one.
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab");
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : "account";
  const setTab = (next: Tab) => setParams(next === "account" ? {} : { tab: next }, { replace: true });
  const upiState = suspended ? "Suspended" : upi.isPending ? "…" : upi.isError ? "Unknown" : upi.data.payment ? "Ready" : "Not set up";

  return (
    <div className="space-y-5">
      <BillingHeader title="Profile & Settings" description="Your account, your mess and how students pay you." />

      <section aria-label="You" className="overflow-hidden rounded-[1.75rem] border border-[#efe6da] bg-white">
        <div className="flex flex-wrap items-center gap-[1.125rem] bg-gradient-to-r from-cream to-white px-6 py-[1.375rem]">
          <span aria-hidden="true" className="grid size-[4.25rem] shrink-0 place-items-center rounded-full bg-brand-600 font-display text-[1.625rem] font-semibold text-white ring-[5px] ring-brand-50">
            {initials(name)}
          </span>
          <div className="min-w-0 flex-[1_1_15rem]">
            <p className="truncate font-display text-[1.625rem] font-semibold text-charcoal">{name}</p>
            <p className="mt-1 text-sm text-[#5b524a]">
              <span>Messwala</span> · {membership.messName}
              {mess.data?.city ? ` · ${mess.data.city}` : ""}
            </p>
          </div>
          <dl className="grid grid-cols-[repeat(3,auto)] gap-x-[1.625rem] gap-y-1">
            <div>
              <dt className="text-xs text-[#6b6158]">UPI</dt>
              <dd className={`mt-0.5 text-sm font-semibold ${upiState === "Ready" ? "text-[#3f6b3a]" : "text-[#845a15]"}`}>{upiState}</dd>
            </div>
            <div>
              <dt className="text-xs text-[#6b6158]">Mess</dt>
              <dd className={`mt-0.5 text-sm font-semibold ${status === "ACTIVE" ? "text-[#3f6b3a]" : "text-[#845a15]"}`}>{status.charAt(0) + status.slice(1).toLowerCase()}</dd>
            </div>
            <div>
              <dt className="text-xs text-[#6b6158]">Unread</dt>
              <dd className="mt-0.5 text-sm font-semibold">{unread}</dd>
            </div>
          </dl>
        </div>
        <div role="tablist" aria-label="Settings sections" className="flex gap-1 overflow-x-auto border-t border-[#f3ece2] px-2 sm:px-4">
          {TABS.map((t) => {
            const on = tab === t.id;
            const I = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={on}
                aria-controls={`panel-${t.id}`}
                tabIndex={on ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                  const i = TABS.findIndex((x) => x.id === t.id);
                  const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length]!;
                  setTab(next.id);
                  document.getElementById(`tab-${next.id}`)?.focus();
                }}
                className={`inline-flex min-h-[3.25rem] shrink-0 items-center gap-2 px-2.5 text-sm whitespace-nowrap sm:px-3.5 [&>svg]:hidden sm:[&>svg]:block transition-colors ${on ? "font-semibold text-brand-700 shadow-[inset_0_-3px_0_#c74732]" : "font-medium text-[#5b524a] hover:text-charcoal"}`}
              >
                <I className="size-[1.0625rem]" aria-hidden="true" />
                {t.label}
              </button>
            );
          })}
        </div>
      </section>

      {demo ? (
        <Alert tone="info" title="Demo account">
          This shared account is read-only: you can look at every setting, but nothing can be saved.
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="min-w-0 space-y-[1.125rem]">
          {tab === "account" ? (
            <>
              <Section title="Personal details" description="How you appear to your staff and in the activity log.">
                {profile.isPending ? (
                  <ListSkeleton label="Loading your details…" rows={2} />
                ) : profile.isError ? (
                  <Failure error={profile.error} retry={() => void profile.refetch()} />
                ) : (
                  <>
                    <NameForm saved={profile.data.name} disabled={demo} />
                    <ReadOnly
                      rows={[
                        ["Sign-in email", profile.data.email ?? "Not set"],
                        ["Phone", profile.data.phone ?? "Not set"],
                      ]}
                      note="Your sign-in email and phone cannot be changed here. Profile photos are not supported yet."
                    />
                  </>
                )}
              </Section>
              <section aria-label="Notifications" className="flex flex-wrap items-center gap-3.5 rounded-[1.75rem] border border-[#efe6da] bg-white px-6 py-[1.125rem]">
                <span aria-hidden="true" className="grid size-[2.625rem] place-items-center rounded-[0.875rem] bg-[#fdf6e9] text-[#845a15]">
                  <BellIcon className="size-[1.125rem]" />
                </span>
                <div className="min-w-0 flex-[1_1_15rem]">
                  <h2 className="text-base font-semibold">Notifications</h2>
                  <p className="mt-0.5 text-[0.8125rem] text-[#6b6158]">
                    You get every notification for the mess.{unread ? ` ${unread} ${unread === 1 ? "is" : "are"} unread.` : ""}
                  </p>
                </div>
                <Link to={`${base}/notifications`} className="inline-flex min-h-10 items-center rounded-full border border-[#efe6da] px-4 text-[0.8125rem] font-semibold text-charcoal hover:border-brand-200 hover:text-brand-700">
                  Open notifications →
                </Link>
              </section>
            </>
          ) : null}

          {tab === "mess" ? (
            <Section title="Mess details" description="The mess you manage.">
              {mess.isPending ? (
                <ListSkeleton label="Loading the mess details…" rows={2} />
              ) : mess.isError ? (
                <Failure error={mess.error} retry={() => void mess.refetch()} />
              ) : (
                <>
                  <ReadOnly
                    rows={[
                      ["Mess name", mess.data.name],
                      ["Status", mess.data.status.charAt(0) + mess.data.status.slice(1).toLowerCase()],
                      ["Time zone", mess.data.timeZone],
                      ...(suspended || demo ? [["City", mess.data.city ?? "Not set"] as [string, string]] : []),
                    ]}
                    note={
                      <>
                        A street address and contact number for the mess are not stored yet. The name cannot be changed here. Meals and service times live in{" "}
                        <Link to={`${base}/setup`} className="font-semibold text-brand-700 hover:underline">
                          Mess setup
                        </Link>
                        .
                      </>
                    }
                  />
                  {suspended || demo ? null : <CityPicker messId={membership.messId} />}
                </>
              )}
            </Section>
          ) : null}

          {tab === "upi" ? (
            <Section title="UPI payments" description="Students scan your QR code and pay you directly. Aaharvatika never holds their money.">
              {suspended ? <p className="text-sm text-[#6b6158]">This mess is suspended.</p> : <UpiSettings messId={membership.messId} disabled={demo} />}
            </Section>
          ) : null}

          {tab === "security" ? (
            <Section title="Security" description="Changing your password signs you out on your other phones and computers.">
              <PasswordForm disabled={demo} />
            </Section>
          ) : null}
        </div>

        <aside>
          <Panel title="Run your mess">
            <ul className="-mx-2.5">
              {MORE.map(([path, label, what, I, tone]) => (
                <li key={path}>
                  <Link to={`${base}/${path}`} className="flex items-center gap-3 rounded-2xl p-2.5 text-charcoal transition-colors hover:bg-[#f8f3ec]">
                    <span aria-hidden="true" className={`grid size-[2.375rem] shrink-0 place-items-center rounded-[0.8rem] ${tone}`}>
                      <I className="size-[1.0625rem]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <strong className="block text-sm font-semibold">{label}</strong>
                      <span className="block text-xs text-[#6b6158]">{what}</span>
                    </span>
                    <span aria-hidden="true" className="text-brand-700">
                      →
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-[1.75rem] border border-[#efe6da] bg-white px-6 py-[1.375rem]">
      <div className="mb-4">
        <h2 className="font-display text-[1.375rem] font-semibold text-charcoal">{title}</h2>
        <p className="mt-1 text-[0.8125rem] leading-snug text-[#6b6158]">{description}</p>
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/** Values that cannot be edited here: cream tiles under a small "Read only" label, so they never look like form fields. */
function ReadOnly({ rows, note }: { rows: [string, string][]; note: ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[0.6875rem] font-semibold tracking-wider text-[#9a8f84] uppercase">Read only</p>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3">
        {rows.map(([term, value]) => (
          <div key={term} className="min-w-0 rounded-[1.125rem] bg-cream px-4 py-3.5">
            <dt className="text-xs text-[#6b6158]">{term}</dt>
            <dd className="mt-1 text-[0.9375rem] font-semibold break-words text-charcoal">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-[#6b6158]">{note}</p>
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
