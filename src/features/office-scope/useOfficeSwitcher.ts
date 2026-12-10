import { useMemo } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { officeKeyToId } from "@/services/officeLookup";
import { useOfficeScope } from "./OfficeScopeContext";

/**
 * The office switcher's groups — shared by the GlobalNav dropdown and the
 * scheduler pop-up window's compact header.
 *
 * "My offices" = the assignments returned by /auth/me-full (home starred);
 * "Other offices" = the rest of the tenant, selectable with a coverage warning
 * until the backend enforces assignments — after that only privileged users
 * see the group.
 */
export function useOfficeSwitcher() {
  const { currentOrganization, organizations } = useAuth();
  const scope = useOfficeScope();

  const myOffices = useMemo(() => {
    const org = organizations.find((o) => o.id === currentOrganization) ?? organizations[0];
    return org?.offices ?? [];
  }, [organizations, currentOrganization]);
  const myOfficeIds = useMemo(
    () => new Set(myOffices.map((o) => officeKeyToId(o.id))),
    [myOffices],
  );
  const otherOffices = useMemo(
    // Deleted (inactive) offices can't be a working office — keep them out of the switcher.
    () => scope.office_options.filter((o) => o.is_active && !myOfficeIds.has(o.id)),
    [scope.office_options, myOfficeIds],
  );
  const showOtherOffices =
    !scope.office_assignment_enforced ||
    scope.can_switch_any_office ||
    scope.can_view_all_offices ||
    myOffices.length === 0;

  // Header label: the catalog name, else the assignment name — never the raw key.
  const currentOfficeName =
    scope.office?.name ??
    myOffices.find((o) => officeKeyToId(o.id) === scope.office_id)?.name ??
    (scope.office_id != null ? "Loading…" : "Select Office");

  return { scope, myOffices, otherOffices, showOtherOffices, currentOfficeName };
}
