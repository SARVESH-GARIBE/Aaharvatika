import { useState } from "react";
import { ActivityIndicator, RefreshControl, Text } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { PERMISSIONS, type MemberResponse, type StaffInvitationResponse, type StaffRole } from "@aaharvatika/shared";
import { can } from "../auth/gate";
import { Choice, FormSheet, useProblem } from "../billing/form";
import { InvitePartnerSheet } from "../deliveries/InvitePartnerSheet";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { useMessMutation } from "../lib/useMessMutation";
import { useActiveMess } from "../mess/ActiveMess";
import { Body, Button, Card, Field, MessChips, Pill, SectionTitle } from "../ui/components";
import { ChipRow, Page } from "../ui/layout";
import { colors } from "../ui/theme";
import * as api from "./staff.api";

const ROLE: Record<StaffRole, string> = { MESSWALA: "Messwala", KITCHEN_STAFF: "Kitchen staff", DELIVERY_PARTNER: "Delivery partner" };
const ROLES = [
  { value: "KITCHEN_STAFF" as StaffRole, label: "Kitchen staff" },
  { value: "MESSWALA" as StaffRole, label: "Messwala (full access)" },
];

export default function StaffScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const allowed = can(active.role, PERMISSIONS.MEMBERS_MANAGE);
  return (
    <Page>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {allowed ? <Staff key={active.messId} messId={active.messId} /> : <Body tone="muted">Your role cannot manage staff.</Body>}
    </Page>
  );
}

type Dialog = { kind: "add" } | { kind: "invite"; role: "KITCHEN_STAFF" | "DELIVERY_PARTNER" } | { kind: "role" | "deactivate" | "reactivate"; member: MemberResponse } | { kind: "revoke"; invitation: StaffInvitationResponse } | null;

function Staff({ messId }: { messId: string }) {
  const members = useQuery({ queryKey: ["mess", messId, "members"], queryFn: ({ signal }) => api.listMembers(messId, signal) });
  const invitations = useQuery({ queryKey: ["mess", messId, "staff-invitations"], queryFn: ({ signal }) => api.listInvitations(messId, signal) });
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  const staff = (members.data ?? []).filter((m) => m.role !== "STUDENT");
  return (
    <>
      <Button label="Invite kitchen staff" onPress={() => setDialog({ kind: "invite", role: "KITCHEN_STAFF" })} />
      <ChipRow>
        <Button label="Invite delivery partner" variant="secondary" onPress={() => setDialog({ kind: "invite", role: "DELIVERY_PARTNER" })} />
        <Button label="Add by email" variant="secondary" onPress={() => setDialog({ kind: "add" })} />
      </ChipRow>

      {invitations.isError ? <Body tone="error">{describeError(invitations.error).message}</Body> : null}
      {invitations.data?.items.length ? <SectionTitle>Pending invitations</SectionTitle> : null}
      {invitations.data?.items.map((i) => (
        <Card key={i.id} label={`Invitation for ${i.name}`}>
          <Text style={{ fontWeight: "700", color: colors.charcoal }}>{i.name}</Text>
          <Text style={{ color: colors.muted }}>{`${ROLE[i.role]} · ${i.phoneMasked} · ${i.status === "PENDING" ? "waiting until" : "expired"} ${formatDay(i.expiresAt)}`}</Text>
          <Button label={`Cancel ${i.name}'s invitation`} variant="secondary" onPress={() => setDialog({ kind: "revoke", invitation: i })} />
        </Card>
      ))}

      <SectionTitle>Staff</SectionTitle>
      {members.isPending ? <ActivityIndicator color={colors.brand600} /> : null}
      {members.isError ? <Body tone="error">{describeError(members.error).message}</Body> : null}
      {staff.map((s) => (
        <Card key={s.id} label={s.name}>
          <Text style={{ fontWeight: "700", color: colors.charcoal }}>{s.name}</Text>
          {s.email ? <Text style={{ color: colors.muted }}>{s.email}</Text> : null}
          <ChipRow>
            <Pill text={ROLE[s.role as StaffRole]} tone="neutral" />
            {s.deactivatedAt ? <Pill text="Disabled" tone="danger" /> : null}
          </ChipRow>
          <ChipRow>
            {s.deactivatedAt ? (
              <Button label={`Reactivate ${s.name}`} variant="secondary" onPress={() => setDialog({ kind: "reactivate", member: s })} />
            ) : (
              <>
                <Button label={`Change ${s.name}'s role`} variant="secondary" onPress={() => setDialog({ kind: "role", member: s })} />
                <Button label={`Disable ${s.name}`} variant="secondary" onPress={() => setDialog({ kind: "deactivate", member: s })} />
              </>
            )}
          </ChipRow>
        </Card>
      ))}

      {dialog?.kind === "invite" ? <InvitePartnerSheet messId={messId} role={dialog.role} onClose={close} /> : null}
      {dialog?.kind === "add" ? <AddSheet messId={messId} onClose={close} /> : null}
      {dialog?.kind === "role" || dialog?.kind === "reactivate" ? <RoleSheet messId={messId} member={dialog.member} reactivating={dialog.kind === "reactivate"} onClose={close} /> : null}
      {dialog?.kind === "deactivate" ? <DisableSheet messId={messId} member={dialog.member} onClose={close} /> : null}
      {dialog?.kind === "revoke" ? <RevokeSheet messId={messId} invitation={dialog.invitation} onClose={close} /> : null}
    </>
  );
}

function AddSheet({ messId, onClose }: { messId: string; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("KITCHEN_STAFF");
  const [problem, setProblem] = useProblem();
  const add = useMessMutation(messId, (v: { email: string; role: StaffRole }) => api.addStaff(messId, v.email, v.role));
  function submit() {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setProblem("Enter their account email");
    setProblem(null);
    add.mutate({ email: email.trim().toLowerCase(), role }, { onSuccess: onClose });
  }
  return (
    <FormSheet title="Add staff" onClose={onClose} pending={add.isPending} error={add.error} problem={problem} submit="Add" onSubmit={submit}>
      <Body tone="muted">They need an Aaharvatika account with this email first.</Body>
      <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
      <Choice label="Role" value={role} options={ROLES} onChange={setRole} />
    </FormSheet>
  );
}

function RoleSheet({ messId, member, reactivating, onClose }: { messId: string; member: MemberResponse; reactivating: boolean; onClose: () => void }) {
  const [role, setRole] = useState<StaffRole>(member.role === "MESSWALA" ? (reactivating ? "MESSWALA" : "KITCHEN_STAFF") : reactivating ? "KITCHEN_STAFF" : "MESSWALA");
  const run = useMessMutation(messId, (r: StaffRole) => (reactivating ? api.reactivate(messId, member.id, r) : api.changeRole(messId, member.id, r)));
  return (
    <FormSheet title={reactivating ? `Reactivate ${member.name}` : `Change ${member.name}'s role`} onClose={onClose} pending={run.isPending} error={run.error} submit={reactivating ? "Reactivate" : "Change role"} onSubmit={() => run.mutate(role, { onSuccess: onClose })}>
      <Choice label="Role" value={role} options={ROLES} onChange={setRole} />
    </FormSheet>
  );
}

function DisableSheet({ messId, member, onClose }: { messId: string; member: MemberResponse; onClose: () => void }) {
  const run = useMessMutation(messId, () => api.deactivate(messId, member.id));
  return (
    <FormSheet title={`Disable ${member.name}?`} onClose={onClose} pending={run.isPending} error={run.error} submit="Disable" danger onSubmit={() => run.mutate(undefined, { onSuccess: onClose })}>
      <Body>They lose access to this mess at once. Their history is kept and they can be reactivated.</Body>
    </FormSheet>
  );
}

function RevokeSheet({ messId, invitation, onClose }: { messId: string; invitation: StaffInvitationResponse; onClose: () => void }) {
  const run = useMessMutation(messId, () => api.revokeInvitation(messId, invitation.id));
  return (
    <FormSheet title={`Cancel ${invitation.name}'s invitation?`} onClose={onClose} pending={run.isPending} error={run.error} submit="Cancel invitation" danger onSubmit={() => run.mutate(undefined, { onSuccess: onClose })}>
      <Body>The link stops working at once.</Body>
    </FormSheet>
  );
}
