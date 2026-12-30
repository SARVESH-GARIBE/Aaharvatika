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
import { useGoogleEnabled, useLinkGoogle } from "../../features/auth/auth.hooks";
import { GoogleButton } from "../../features/auth/GoogleButton";
import { changePassword, getProfile, updateProfile } from "../../features/auth/auth.api";
import { useMe } from "../../features/auth/auth.hooks";
import { useDemoImportStatus } from "../../features/demo-import/demo-import.api";
import { UpiSettings } from "../../features/upi/UpiSettings";
import { useMessProfile } from "../../features/mess/mess.queries";
import { describeError } from "../../lib/errors";
import { ME_KEY } from "../../lib/query-client";
import { LANGUAGES, type Language } from "@aaharvatika/shared";
import { useSetLanguage } from "../../features/language/language.hooks";
import { translator, useI18n, useT } from "../../i18n";
import { useMess } from "../../routes/mess-context";
import { CityPicker } from "./SetupPages";

const PROFILE_KEY = ["profile"] as const;

/** The messwala's own details, the mess's details and where each setting lives. Only server-supported fields are editable. */
export function ProfilePage() {
  const t = useT();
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
      <PageHeader title={t("nav.profile")} />

      <div className={`${cardClass} overflow-hidden`}>
        <div aria-hidden="true" className="h-1.5 bg-brand-600" />
        <div className="flex items-center gap-4 p-4 sm:p-5">
          <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-full bg-brand-600 text-lg font-semibold text-white ring-4 ring-brand-50 sm:size-16 sm:text-xl">
            {initials(name)}
          </span>
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold text-charcoal">{name}</p>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600">
              <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700">{t("role.MESSWALA")}</span>
              <span className="min-w-0 break-words">{membership.messName}</span>
            </div>
          </div>
        </div>
      </div>

      {demo ? (
        <Alert tone="info" title={t("profile.demoTitle")}>
          {t("profile.demoText")}
        </Alert>
      ) : null}

      <LanguageSection demo={demo} />

      <Section title={t("profile.personal")} icon={UsersIcon} description={t("profile.personalDesc")}>
        {profile.isPending ? (
          <ListSkeleton label={t("profile.loadingDetails")} rows={2} />
        ) : profile.isError ? (
          <Failure error={profile.error} retry={() => void profile.refetch()} />
        ) : (
          <>
            <NameForm saved={profile.data.name} disabled={demo} />
            <ReadOnly
              rows={[
                [t("profile.email"), profile.data.email ?? t("common.notSet")],
                [t("profile.phone"), profile.data.phone ?? t("common.notSet")],
              ]}
              note={t("profile.readOnlyNote")}
            />
          </>
        )}
      </Section>

      <Section title={t("profile.mess")} icon={SettingsIcon} description={t("profile.messDesc")}>
        {mess.isPending ? (
          <ListSkeleton label={t("profile.loadingMess")} rows={2} />
        ) : mess.isError ? (
          <Failure error={mess.error} retry={() => void mess.refetch()} />
        ) : (
          <>
            {suspended || demo ? null : <CityPicker messId={membership.messId} />}
            <ReadOnly
              rows={[
                [t("profile.messName"), mess.data.name],
                [t("profile.status"), t(`profile.status${mess.data.status}`)],
                [t("profile.timeZone"), mess.data.timeZone],
                ...(suspended || demo ? [[t("profile.city"), mess.data.city ?? t("common.notSet")] as [string, string]] : []),
              ]}
              note={t("profile.messNote")}
            />
          </>
        )}
      </Section>

      <Section title={t("profile.upi")} icon={WalletIcon} description={t("profile.upiDesc")}>
        {suspended ? <p className="text-sm text-slate-600">{t("profile.suspended")}</p> : <UpiSettings messId={membership.messId} disabled={demo} />}
      </Section>

      <Section title={t("profile.security")} icon={ShieldIcon} description={t("profile.securityDesc")}>
        <PasswordForm disabled={demo} />
        {demo ? null : <LinkGoogle />}
      </Section>

      <Section title={t("profile.notifPrefs")} icon={BellIcon} description={t("profile.notifPrefsDesc")}>
        <Link to={`${base}/notifications`} className={`${linkClass} inline-block text-sm`}>
          {t("profile.openNotifications")}
        </Link>
      </Section>

      <Section title={t("profile.operational")} icon={SlidersIcon} description={t("profile.operationalDesc")}>
        <ul className="grid gap-2 sm:grid-cols-2">
          {[
            ["setup", t("nav.messSetup"), t("profile.linkSetup")],
            ["whatsapp", t("nav.whatsapp"), t("profile.linkWhatsapp")],
            ["menus/templates", t("nav.menuTemplates"), t("profile.linkTemplates")],
            ["closures", t("nav.closures"), t("profile.linkClosures")],
            ["billing/policy", t("nav.billingPolicy"), t("profile.linkPolicy")],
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
  const t = useT();
  return (
    <div className="rounded-xl border border-dashed border-line-strong bg-canvas p-3.5">
      <p className="mb-2 text-[0.6875rem] font-semibold tracking-wider text-slate-500 uppercase">{t("profile.readOnly")}</p>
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
  const t = useT();
  return (
    <div className="space-y-2">
      <Alert tone="error">{describeError(error).message}</Alert>
      <Button onClick={retry}>{t("common.tryAgain")}</Button>
    </div>
  );
}

function NameForm({ saved, disabled }: { saved: string; disabled: boolean }) {
  const t = useT();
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
      toast.show("success", t("profile.nameSaved"));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = updateProfileSchema.safeParse({ name });
    setInvalid(parsed.success ? null : t("profile.nameRequired"));
    if (parsed.success) save.mutate(parsed.data);
  }

  return (
    <form noValidate onSubmit={submit} className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <label htmlFor="profile-name" className={labelClass}>
            {t("profile.name")}
          </label>
          <input id="profile-name" autoComplete="name" value={name} disabled={disabled} onChange={(e) => setName(e.target.value)} aria-invalid={invalid ? true : undefined} className={inputClass} />
        </div>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={disabled || name.trim() === saved} className="w-full sm:w-auto">
          {t("profile.saveName")}
        </Button>
      </div>
      {invalid ? <p className={fieldErrorClass}>{invalid}</p> : null}
      {name.trim() !== saved && !save.isPending ? (
        <p className="text-xs font-medium text-brand-700">{t("common.unsavedChanges")}</p>
      ) : save.isSuccess ? (
        <p className="text-xs font-medium text-success-900">{t("common.saved")}</p>
      ) : null}
      {save.isError ? <Alert tone="error">{describeError(save.error).message}</Alert> : null}
    </form>
  );
}

const EMPTY = { currentPassword: "", newPassword: "", confirm: "" };

function PasswordForm({ disabled }: { disabled: boolean }) {
  const t = useT();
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
    if (values.newPassword !== values.confirm) next.confirm = t("profile.passwordMismatch");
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
      {field("currentPassword", t("profile.currentPassword"), "current-password")}
      {field("newPassword", t("profile.newPassword"), "new-password")}
      {field("confirm", t("profile.repeatPassword"), "new-password")}
      {save.isError ? <Alert tone="error">{describeError(save.error).message}</Alert> : null}
      {save.isSuccess ? <p className="text-sm font-medium text-success-900">{t("profile.passwordChanged")}</p> : null}
      <Button type="submit" variant="primary" loading={save.isPending} disabled={disabled} className="w-full sm:w-auto">
        {t("profile.changePassword")}
      </Button>
    </form>
  );
}

/** Links a Google account to this account. Needs the password again, so a stolen session cannot attach someone else's Google. */
function LinkGoogle() {
  const on = useGoogleEnabled().data === true;
  const link = useLinkGoogle();
  const [password, setPassword] = useState("");
  const [needPassword, setNeedPassword] = useState(false);
  if (!on) return null;
  return (
    <div className="mt-6 max-w-sm space-y-3 border-t border-slate-200 pt-4">
      <h3 className="text-sm font-semibold">Sign in with Google</h3>
      <p className="text-sm text-slate-600">Link your Google account to sign in with one tap. You will be asked for your password to confirm it is you.</p>
      <div>
        <label htmlFor="google-link-password" className={labelClass}>Your password</label>
        <PasswordInput id="google-link-password" autoComplete="current-password" value={password} onChange={(e) => (link.reset(), setNeedPassword(false), setPassword(e.target.value))} />
        {needPassword ? <p className={fieldErrorClass}>Enter your password first.</p> : null}
      </div>
      <GoogleButton text="signin_with" onCredential={(idToken) => (password ? link.mutate({ idToken, password }, { onSuccess: () => setPassword("") }) : setNeedPassword(true))} />
      {link.isError ? <Alert tone="error">{describeError(link.error).message}</Alert> : null}
      {link.isSuccess ? <p className="text-sm font-medium text-success-900">Google linked{link.data.email ? `: ${link.data.email}` : ""}.</p> : null}
    </div>
  );
}

/** Each person's own language: shown at once, kept on the server for their next sign-in on any device. */
function LanguageSection({ demo }: { demo: boolean }) {
  const t = useT();
  const { language } = useI18n();
  const toast = useToast();
  const change = useSetLanguage((chosen) => (demo ? undefined : toast.show("error", translator(chosen)("language.saveFailed"))));
  return (
    <Section title={t("language.title")} icon={SlidersIcon} description={t("language.desc")}>
      <div className="max-w-xs">
        <label htmlFor="ui-language" className={labelClass}>
          {t("language.label")}
        </label>
        <select
          id="ui-language"
          className={inputClass}
          value={language}
          onChange={(e) => change.mutate(e.target.value as Language, { onSuccess: (_r, chosen) => toast.show("success", translator(chosen)("language.saved")) })}
        >
          {LANGUAGES.map((code) => (
            // Each language is named in itself, so a person can always find their own.
            <option key={code} value={code} lang={code}>
              {t(`language.${code}`)}
            </option>
          ))}
        </select>
        {demo ? <p className={hintClass}>{t("language.demoNote")}</p> : null}
      </div>
    </Section>
  );
}
