/** One of the signed-in student's own memberships. The name is the one that mess uses for them. */
export interface StudentMembershipView {
  membershipId: string;
  messId: string;
  messName: string;
  displayName: string;
}
export interface StudentSessionResponse {
  memberships: StudentMembershipView[];
}
