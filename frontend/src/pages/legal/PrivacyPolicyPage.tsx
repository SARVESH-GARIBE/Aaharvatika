import { Link } from "react-router";
import { COMPANY, UNCONFIRMED } from "../../lib/company";
import { Bullets, ContactBlock, LegalLayout, Section } from "./LegalLayout";

/**
 * Public, no sign-in. Every statement here describes something the product does today; where the company still has to
 * confirm a detail it is a bracketed placeholder (see lib/company.ts). Keep it in step with the code: when what is
 * collected, kept or shared changes, change this page in the same commit.
 */
export function PrivacyPolicyPage() {
  return (
    <LegalLayout
      title="Privacy Policy"
      intro={`${COMPANY.product} is a mess-management service run by ${COMPANY.legalName} ("we", "us"). This page explains what we collect, why, who can see it and how to ask us to change or delete it.`}
    >
      <p className="text-sm text-stone-600">Effective: {UNCONFIRMED.effectiveDate}</p>

      <Section title="Who this applies to">
        <p>
          {COMPANY.product} is used by independent messes. Each mess (the &ldquo;Messwala&rdquo;) decides who joins it and is
          responsible for the information about its own students and staff. We process that information on the mess&apos;s
          behalf to run the service. This policy covers Messwalas, students, kitchen staff and delivery partners.
        </p>
      </Section>

      <Section title="What we collect">
        <Bullets
          items={[
            <><strong>Account and contact details:</strong> name, email address (for people who sign in to the website or app) and mobile number. Passwords are stored only as a salted one-way hash, never in readable form. Students have no password: they are identified by their WhatsApp number.</>,
            <><strong>Mess membership:</strong> which mess you belong to and your role (Messwala, student, kitchen staff or delivery partner), and a student&apos;s meal plan.</>,
            <><strong>Attendance and meals:</strong> meal collections, meal passes, student attendance and kitchen staff attendance.</>,
            <><strong>Payments and billing records:</strong> fees, amounts due, payments the Messwala records, statements, refunds, expenses, and images of payment proofs or receipts that are uploaded. Students pay the mess directly by UPI; {COMPANY.product} records what the mess records and does not hold student money. A mess&apos;s UPI ID is stored encrypted.</>,
            <><strong>Delivery information:</strong> a student&apos;s delivery address and map point, trips and stops, and a delivery partner&apos;s location <em>only while a trip is active</em>.</>,
            <><strong>WhatsApp information:</strong> the phone number you message from, your consent to receive messages (and any STOP), the type of request you sent and its outcome, delivery and read receipts, and a one-way hash of the sender number used for rate limiting. We do not keep the text of your incoming messages in that record, and outgoing messages are built when they are sent from current records. If a mess has switched on the optional AI assistant, the text of that assistant conversation is kept for up to 30 days so the conversation can continue, then deleted.</>,
            <><strong>WhatsApp Business connection (Messwalas):</strong> the WhatsApp Business Account ID, phone-number ID, displayed number and verified business name of the number the Messwala connects, and an access token issued by Meta for that account. The token is stored encrypted, is used only on our servers and is never shown in the website or app.</>,
            <><strong>Technical records:</strong> audit entries of important actions (who did what, when) and server logs. Logs are set to hide passwords, tokens and phone numbers.</>,
          ]}
        />
      </Section>

      <Section title="Why we use it">
        <Bullets
          items={[
            "To run the mess: menus, meal collection by QR pass, attendance, billing and delivery.",
            "To send you messages you asked for or agreed to on WhatsApp, such as your meal pass, menu, dues, shortage notices and delivery updates.",
            "To let a Messwala manage their own students, staff and delivery partners.",
            "To keep the service secure, prevent misuse and keep an audit trail.",
            "To meet accounting and legal obligations.",
          ]}
        />
        <p>We do not sell personal information and we do not use it for advertising.</p>
      </Section>

      <Section title="WhatsApp and Meta">
        <p>
          Each Messwala connects their own WhatsApp Business number through Meta&apos;s Embedded Signup. Messages to and from
          that mess&apos;s students, staff and delivery partners go through that number using Meta&apos;s WhatsApp Business
          Platform (Cloud API). There is no shared {COMPANY.product} number. Meta processes messages, phone numbers and
          delivery data under its own terms and privacy policy, which apply in addition to this one. Messages also remain
          on your own phone and in your WhatsApp account, which we cannot delete for you.
        </p>
        <p>You can stop receiving messages at any time by sending STOP to the mess&apos;s WhatsApp number.</p>
      </Section>

      <Section title="Who can see your information">
        <Bullets
          items={[
            "Every record belongs to one mess, and each request is checked against that mess. A Messwala cannot see another mess's students, payments or WhatsApp data.",
            "Within a mess, access follows role. Kitchen staff see meal collection, menus and their own attendance, not money. Delivery partners see only their own trips and stops. Students see only their own information.",
            "Incoming WhatsApp events are matched to a mess by the connected phone-number ID that Meta reports, after checking Meta's signature. Nothing else in a message decides which mess it belongs to.",
          ]}
        />
      </Section>

      <Section title="Service providers">
        <p>We use these providers to run the service. They process data only to provide their service to us:</p>
        <Bullets
          items={[
            "Meta Platforms (WhatsApp Business Platform): sending and receiving WhatsApp messages and connecting WhatsApp Business Accounts.",
            "Render: hosting of our server. Vercel: hosting of the website. Neon: our PostgreSQL database.",
            "Resend: sending emails such as password resets, where email is enabled.",
            "Google (Gemini): only where the optional AI assistant or AI-assisted receipt reading is switched on, text sent to it is processed to produce an answer.",
            "Map and routing services: to show delivery routes.",
          ]}
        />
      </Section>

      <Section title="How long we keep it">
        <Bullets
          items={[
            "Account, membership, attendance and billing records are kept while the mess uses the service, and billing and audit records are kept as long as accounting or legal obligations require.",
            "Meal passes that were never used are deleted 90 days after they stop being valid. AI assistant conversations are deleted after 30 days. Abandoned receipt uploads and old, finished join requests are cleaned up automatically.",
            "When a Messwala disconnects WhatsApp, the stored access token is erased and waiting messages are cancelled straight away.",
            "Deletion on request is explained on our Data deletion page.",
          ]}
        />
      </Section>

      <Section title="Security">
        <Bullets
          items={[
            "Connections use HTTPS. Passwords are hashed. WhatsApp access tokens and UPI IDs are encrypted before they are stored.",
            "Messages from Meta are accepted only if they carry a valid signature.",
            "Important actions are written to an audit log.",
          ]}
        />
        <p>No system is perfectly secure. If you think your account has been misused, contact us straight away.</p>
      </Section>

      <Section title="Your choices and rights">
        <p>
          You can ask us to show you the information we hold about you, correct it, delete it, or stop using it for a
          purpose you did not agree to. You can withdraw WhatsApp consent with STOP. Messwalas can end a student&apos;s
          membership. To make a request, follow our <Link className="font-medium text-brand-700 underline underline-offset-2" to="/data-deletion">Data deletion</Link> page or write to us below. Because a mess controls its own students&apos; records, we may need to
          involve the mess in your request. You may also complain to us, and to the authority that applies to you under Indian law.
        </p>
        <p>Complaints are handled by: {UNCONFIRMED.grievanceContact}.</p>
      </Section>

      <Section title="Changes">
        <p>If we change this policy we will update this page and its effective date. Material changes will also be shown in the product.</p>
      </Section>

      <Section title="Contact us">
        <ContactBlock purpose="Privacy questions and requests" />
      </Section>
    </LegalLayout>
  );
}
