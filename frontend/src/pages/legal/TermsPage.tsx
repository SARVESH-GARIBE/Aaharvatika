import { COMPANY, UNCONFIRMED } from "../../lib/company";
import { Bullets, ContactBlock, LegalLayout, Section } from "./LegalLayout";

/** Public, no sign-in. Price statements follow the billing screen; the court and the dates are the company's to confirm. */
export function TermsPage() {
  return (
    <LegalLayout
      title="Terms of Service"
      intro={`These terms are between you and ${COMPANY.legalName} (the operator of ${COMPANY.product}). By creating an account, joining a mess or using the service you accept them.`}
    >
      <p className="text-sm text-stone-600">Effective: {UNCONFIRMED.effectiveDate}</p>

      <Section title="The service">
        <p>
          {COMPANY.product} helps independent messes run daily operations: menus, meal collection, attendance, billing records,
          expenses, delivery, and communication with students, kitchen staff and delivery partners over WhatsApp, the website
          and the Android app. Each mess is run by its Messwala, who is the mess&apos;s account holder. We provide the tools; we do not
          run any mess and we are not a party to the arrangement between a mess and its students.
        </p>
      </Section>

      <Section title="Using the service">
        <Bullets
          items={[
            "Give accurate information and keep your sign-in details to yourself. You are responsible for what happens under your account.",
            "Use the service only for lawful mess operations, and only as your role allows.",
            "Do not try to access another mess's data, probe or disrupt the service, send spam, or use it to harass anyone.",
            "Do not upload anything unlawful or anything you have no right to share.",
          ]}
        />
      </Section>

      <Section title="Messwala responsibilities">
        <Bullets
          items={[
            "You decide who is added to your mess and you are responsible for having the right to add them and to message them, including their agreement to receive WhatsApp messages.",
            "You are responsible for the accuracy of menus, prices, dues and payment records you enter. Students pay the mess directly; payments count only when you record them.",
            "You must follow WhatsApp's and Meta's terms and policies for the number you connect, including their business and messaging rules.",
            "Keep staff and delivery-partner access up to date, and remove people who should no longer have it.",
          ]}
        />
      </Section>

      <Section title="WhatsApp number connection and disconnection">
        <p>
          A Messwala connects their own WhatsApp Business number through Meta&apos;s Embedded Signup and authorises {COMPANY.product} to
          send and receive messages through it for that mess. You can disconnect at any time from the WhatsApp page of the
          dashboard. Disconnecting erases the access token we hold, stops us sending from that number and cancels messages that
          were waiting. Messages and your WhatsApp account remain yours and Meta&apos;s. Meta may charge for some messages on
          your WhatsApp Business account under its own pricing; those charges are between you and Meta.
        </p>
      </Section>

      <Section title="Consent and opting out">
        <p>
          Students, kitchen staff and delivery partners receive WhatsApp messages from a mess only after they have joined it
          or been linked to it. Anyone can stop student messages by sending STOP to the mess&apos;s number, and a linked staff
          member or delivery partner can send STOP to unlink. We stop messaging a number once it opts out.
        </p>
      </Section>

      <Section title="Payments and subscription">
        <Bullets
          items={[
            "Platform pricing is shown in the Billing section of the dashboard. At the time of writing it is ₹50 per billable student per month for a mess. We invoice the Messwala for it.",
            "Student fees are paid to the mess, not to us. We do not hold or move student money.",
            "Taxes, if any apply, are shown on the invoice.",
            "We may change prices for future periods and will tell you in the product first.",
          ]}
        />
      </Section>

      <Section title="Availability and changes">
        <p>
          We work to keep the service running but do not promise it will always be available or error-free. We may change or
          retire features. Depending on third parties such as Meta, hosting and the network, some messages can be delayed or
          fail; the dashboard shows delivery status where it is known.
        </p>
      </Section>

      <Section title="Suspension and ending">
        <p>
          You can stop using the service at any time. We may suspend or end access that breaks these terms, puts others at risk,
          or is not paid for, and will say why where we can. When an account ends, your data is handled as described in our
          Privacy Policy and Data deletion page.
        </p>
      </Section>

      <Section title="Liability">
        <p>
          To the extent the law allows, the service is provided &ldquo;as is&rdquo;, and we are not liable for indirect or consequential
          loss, for loss caused by third-party services, or for decisions you make from information in the product. Any cap on our total
          liability is: {UNCONFIRMED.liabilityCap}. Nothing here limits liability that cannot be limited by law.
        </p>
      </Section>

      <Section title="Governing law">
        <p>
          These terms are governed by the laws of India. Disputes are subject to the courts at {UNCONFIRMED.jurisdiction}.
        </p>
      </Section>

      <Section title="Changes to these terms">
        <p>We may update these terms. If we make a material change we will tell you in the product, and continued use after that means you accept it.</p>
      </Section>

      <Section title="Contact">
        <ContactBlock purpose="Questions about these terms" />
      </Section>
    </LegalLayout>
  );
}
