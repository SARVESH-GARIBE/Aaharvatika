import { Link } from "react-router";
import { COMPANY, UNCONFIRMED } from "../../lib/company";
import { Bullets, ContactBlock, LegalLayout, Section } from "./LegalLayout";

/**
 * Public, no sign-in. This is the "data deletion instructions" address Meta asks for. It says only what exists:
 * disconnecting WhatsApp and STOP are built and tested; deleting a whole account or a person's data is NOT a button yet,
 * it is a request handled by people. Do not describe a self-service deletion here until one is built and tested.
 */
export function DataDeletionPage() {
  const mailto = `mailto:${COMPANY.contactEmail}?subject=${encodeURIComponent("AaharVatika data deletion request")}`;
  return (
    <LegalLayout
      title="Data deletion"
      intro={`How to stop ${COMPANY.product} messaging you, disconnect WhatsApp, and ask us to delete your account or personal data.`}
    >
      <Section title="1. Stop WhatsApp messages (immediate)">
        <p>
          Send <strong>STOP</strong> to the mess&apos;s WhatsApp number. We stop sending you messages from that mess straight away.
          A linked kitchen staff member or delivery partner can send STOP to unlink their number.
        </p>
      </Section>

      <Section title="2. Messwalas: disconnect WhatsApp (immediate, self-service)">
        <p>Sign in, open <strong>WhatsApp</strong> in your mess, and choose <strong>Disconnect</strong>. This:</p>
        <Bullets
          items={[
            "erases the access token we stored for your WhatsApp Business Account, so we can no longer send from that number;",
            "stops us receiving messages for that number, and cancels messages that were still waiting to be sent;",
            "asks Meta to stop sending events for your account to us.",
          ]}
        />
        <p>
          You can also remove {COMPANY.product} yourself in your Meta Business settings under integrations. Your WhatsApp Business
          Account itself, and your chats, stay with you and Meta.
        </p>
      </Section>

      <Section title="3. Ask us to delete your account or personal data">
        <p>
          There is <strong>not yet a delete button</strong> in the product. Deletion is a request that our team handles after checking
          it is really you. Email us from the address or tell us the mobile number registered with {COMPANY.product}:
        </p>
        <p>
          <a className="inline-block rounded-lg bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700" href={mailto}>
            Email a deletion request
          </a>
        </p>
        <Bullets
          items={[
            "Say whether you want your whole account deleted, or only some data, and which mess you were part of.",
            <>We reply to confirm we received it within {UNCONFIRMED.acknowledgementTimeline}, and complete it within {UNCONFIRMED.deletionTimeline}, unless we tell you why more time is needed.</>,
            "If you are a student or staff member, your mess controls its own records, so we may contact the Messwala to carry out part of the request.",
            "A Messwala who wants a whole mess deleted should say so in the request and name the mess.",
          ]}
        />
      </Section>

      <Section title="What is deleted, and what must be kept">
        <p>
          We delete or anonymise the personal details we are not required to keep: for example your name, email address, mobile
          number, delivery address and WhatsApp connection details. Records that accounting, tax or other legal rules require us
          or your mess to keep, such as invoices, payment and ledger entries and the audit log of actions, are kept for as long as
          the rule requires and are then deleted. We will tell you in our reply what falls into each group.
        </p>
      </Section>

      <Section title="Data held by others">
        <p>
          Messages already delivered stay on your phone and in your WhatsApp account, and Meta keeps data under its own policy;
          delete those in WhatsApp or ask Meta. Backups age out on our hosting provider&apos;s schedule.
        </p>
      </Section>

      <Section title="Contact">
        <ContactBlock purpose="Deletion requests" />
        <p className="text-sm text-stone-600">See also our <Link className="underline underline-offset-2" to="/privacy">Privacy Policy</Link>.</p>
      </Section>
    </LegalLayout>
  );
}
