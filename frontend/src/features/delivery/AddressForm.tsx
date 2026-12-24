import { deliveryAddressSchema, type DeliveryAddressInput, type DeliveryPreference } from "@aaharvatika/shared";
import { useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ErrorNote, TextArea, TextInput } from "../billing/ui";

type Field = "line1" | "area" | "landmark" | "city" | "pinCode" | "latitude" | "instructions";

const PREFERENCE_LABEL: Record<DeliveryPreference, { title: string; hint: string }> = {
  HOME_DELIVERY: { title: "Deliver to my address", hint: "Food is brought to the address below." },
  MESS_PICKUP: { title: "I will collect from the mess", hint: "No delivery is planned for you." },
};

/**
 * One address form for both sides: the student on their own link, and the messwala on a student's page. It checks the
 * same rules as the server (the shared schema), and it never reads the device location unless the person taps the button.
 */
export function AddressForm({
  initial,
  pending,
  error,
  submitLabel = "Save address",
  onSubmit,
  saved = false,
}: {
  initial: DeliveryAddressInput;
  pending: boolean;
  error: unknown;
  submitLabel?: string;
  onSubmit: (value: DeliveryAddressInput) => void;
  /** Shows a quiet "Saved" note after a successful save. */
  saved?: boolean;
}) {
  const [preference, setPreference] = useState<DeliveryPreference>(initial.preference);
  const [text, setText] = useState({
    line1: initial.line1 ?? "",
    area: initial.area ?? "",
    landmark: initial.landmark ?? "",
    city: initial.city ?? "",
    pinCode: initial.pinCode ?? "",
    instructions: initial.instructions ?? "",
  });
  const [coords, setCoords] = useState<{ latitude: string; longitude: string }>({ latitude: initial.latitude === null ? "" : String(initial.latitude), longitude: initial.longitude === null ? "" : String(initial.longitude) });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [locating, setLocating] = useState<"idle" | "busy" | "denied" | "unsupported">("idle");
  const set = (key: keyof typeof text) => (value: string) => setText((t) => ({ ...t, [key]: value }));
  const home = preference === "HOME_DELIVERY";
  const hasPoint = coords.latitude.trim() !== "" && coords.longitude.trim() !== "";

  function locate() {
    if (!("geolocation" in navigator)) return setLocating("unsupported");
    setLocating("busy");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setCoords({ latitude: p.coords.latitude.toFixed(6), longitude: p.coords.longitude.toFixed(6) });
        setLocating("idle");
      },
      () => setLocating("denied"),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  }

  function submit() {
    const number = (v: string) => (v.trim() === "" ? null : Number(v));
    const parsed = deliveryAddressSchema.safeParse({
      preference,
      line1: home ? text.line1 : null,
      area: home ? text.area : null,
      landmark: home ? text.landmark : null,
      city: home ? text.city : null,
      pinCode: home && text.pinCode.trim() !== "" ? text.pinCode : null,
      latitude: home ? number(coords.latitude) : null,
      longitude: home ? number(coords.longitude) : null,
      instructions: home ? text.instructions : null,
    });
    if (!parsed.success) {
      const next: Partial<Record<Field, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = (issue.path[0] === "longitude" ? "latitude" : issue.path[0]) as Field;
        next[key] ??= issue.message;
      }
      return setErrors(next);
    }
    setErrors({});
    onSubmit(parsed.data);
  }

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending) submit();
      }}
    >
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-sm font-medium text-charcoal">How do you get your meals?</legend>
        {(Object.keys(PREFERENCE_LABEL) as DeliveryPreference[]).map((value) => (
          <label key={value} className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 text-sm transition-colors ${preference === value ? "border-brand-600 bg-brand-50" : "border-line bg-white hover:border-line-strong"}`}>
            <input type="radio" name="preference" value={value} checked={preference === value} onChange={() => setPreference(value)} className="mt-0.5 size-4 accent-brand-600" />
            <span>
              <span className="block font-semibold text-charcoal">{PREFERENCE_LABEL[value].title}</span>
              <span className="block text-xs text-slate-600">{PREFERENCE_LABEL[value].hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {home ? (
        <div className="space-y-4">
          <TextInput label="Room, flat or address line" value={text.line1} onChange={set("line1")} error={errors.line1} />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextInput label="Area" value={text.area} onChange={set("area")} error={errors.area} />
            <TextInput label="Landmark (optional)" value={text.landmark} onChange={set("landmark")} error={errors.landmark} />
            <TextInput label="City" value={text.city} onChange={set("city")} error={errors.city} />
            <TextInput label="PIN code" value={text.pinCode} onChange={set("pinCode")} error={errors.pinCode} inputMode="numeric" />
          </div>
          <TextArea label="Delivery instructions (optional)" value={text.instructions} onChange={set("instructions")} error={errors.instructions} hint="For example: call at the gate, leave with the guard." />

          <div className="space-y-2 rounded-xl border border-line bg-canvas p-4">
            <p className="text-sm font-semibold text-charcoal">Map location</p>
            <p className="text-xs text-slate-600">Helps the delivery partner find you and lets the app estimate when food arrives. Your location is read only when you tap the button, only from this device, and only to fill the two numbers below.</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={locate} loading={locating === "busy"}>
                {hasPoint ? "Update from my location" : "Use my current location"}
              </Button>
              {hasPoint ? (
                <Button size="sm" variant="ghost" onClick={() => setCoords({ latitude: "", longitude: "" })}>
                  Remove location
                </Button>
              ) : null}
            </div>
            {hasPoint ? (
              <p className="text-xs text-slate-600">
                Pinned at {coords.latitude}, {coords.longitude}. Be at your delivery address when you tap the button.
              </p>
            ) : (
              <p className="text-xs text-slate-600">No location yet. Delivery still works, but no arrival time can be shown.</p>
            )}
            {locating === "denied" ? <Alert tone="warning">Location was not shared. You can allow it in your browser settings, or enter the numbers below.</Alert> : null}
            {locating === "unsupported" ? <Alert tone="warning">This device cannot share a location. You can enter the numbers below, or leave them empty.</Alert> : null}
            <details className="text-xs text-slate-600">
              <summary className="cursor-pointer font-medium text-charcoal">Enter coordinates by hand</summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <TextInput label="Latitude" value={coords.latitude} onChange={(v) => setCoords((c) => ({ ...c, latitude: v }))} inputMode="decimal" error={errors.latitude} />
                <TextInput label="Longitude" value={coords.longitude} onChange={(v) => setCoords((c) => ({ ...c, longitude: v }))} inputMode="decimal" />
              </div>
            </details>
          </div>
        </div>
      ) : null}

      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" loading={pending}>
          {submitLabel}
        </Button>
        {saved && !pending && !error ? (
          <span role="status" className="text-sm font-medium text-success-700">
            Saved.
          </span>
        ) : null}
      </div>
    </form>
  );
}
