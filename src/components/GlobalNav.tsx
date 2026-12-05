import { useNavigate, useLocation } from "react-router-dom";
import {
  Calendar,
  Users,
  CreditCard,
  FileText,
  BarChart3,
  Settings,
  HelpCircle,
  User,
  LogOut,
  ChevronDown,
  Search,
  UserPlus,
  Building2,
  DollarSign,
  Wrench,
  Shield,
  Stethoscope,
  Pill,
  Receipt,
  Bell,
  Activity,
  ClipboardList,
  FileSpreadsheet,
  ListChecks,
  FileCheck,
  Repeat,
  Database,
  Clock,
  Link2,
  UserCheck,
  CalendarClock,
  Heart,
  AlertCircle,
  Target,
  Ruler,
  Mail,
  UserX,
  MapPin,
  RotateCcw,
  MonitorPlay,
  Smartphone,
  Wallet,
  Clipboard,
  TrendingUp,
  Briefcase,
  Network,
  FileBarChart,
  Layers,
  Lock,
  FileEdit,
  Tag,
  Send,
  Star,
  SearchCheck,
  Archive,
  Package,
  UserCog,
  Phone,
  Globe,
  Zap,
  Download,
  Lightbulb,
  BookOpen,
  ClipboardCheck,
  Loader2,
  LifeBuoy,
  Bug,
  MessageCircle,
  Usb,
  FlaskConical,
} from "lucide-react";
import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { SubmenuPortal } from "./navigation/SubmenuPortal";
import { components } from "../styles/theme.js";
import OrganizationSwitcher from "./navigation/OrganizationSwitcher.js";
import { useAuth } from "../contexts/AuthContext.js";
import { useOfficeScope } from "@/features/office-scope";
import { officeKeyToId } from "@/services/officeLookup";
import { useMessagingContext } from "../contexts/ChatContext.js";
import ChatLauncher from "../features/messaging/components/ChatLauncher";
import SmsReplyBell from "@/features/sms/notifications/SmsReplyBell";
import ReportIssueButton from "./help/components/ReportIssueButton";
import { TimeClockButton, useLogoutClockGuard } from "../features/time-clock";
import { useHelp } from "./help";
import { useAppointNow } from "@/features/appointnow/AppointNowContext";
import { useRights, type RightCode } from "@/features/access-control";
import api from "../services/api.js";
import { layoutRect } from "@/utils/uiZoom";

// RBAC: view-or-full right(s) that grant each Setup screen, keyed by nav path.
// A leaf not listed here is always shown; a submenu group with no visible child is
// hidden, and the top-level Setup button hides when nothing remains. While the
// access-control kill-switch is dark, `hasAny` grants everything → nothing hides.
const SETUP_NAV_RIGHTS: Record<string, RightCode[]> = {
  "/setup/account-info": ["setup_account_screen_view_only", "setup_account_screen_full_control"],
  "/setup/offices/office-setup": ["setup_office_screen_view_only", "setup_office_screen_full_control"],
  "/setup/offices/office-assignment": ["setup_security_user_per_office_screen_view_only", "setup_security_user_per_office_screen_full_control"],
  "/setup/security/users": ["setup_security_users_screen_view_only", "setup_security_users_screen_full_control"],
  "/setup/security/groups": ["setup_security_groups_screen_view_only", "setup_security_groups_screen_full_control"],
  "/setup/devices/signature-pad": ["setup_signature_pad_device_full_control"],
  "/setup/providers/provider-setup": ["setup_provider_screen_view_only", "setup_provider_screen_full_control"],
  "/setup/insurance/dashboard": ["setup_insurance_plans_screen_view_only", "setup_insurance_plans_screen_full_control"],
  "/setup/insurance/insurance-plans": ["setup_insurance_plans_screen_view_only", "setup_insurance_plans_screen_full_control"],
  "/setup/insurance/custom-coverage": ["setup_insurance_custom_coverage_screen_view_only", "setup_insurance_custom_coverage_screen_full_control"],
  "/setup/insurance/dental-carriers": ["setup_insurance_dental_carriers_screen_view_only", "setup_insurance_dental_carriers_screen_full_control"],
  "/setup/insurance/medical-carriers": ["setup_insurance_medical_carriers_screen_view_only", "setup_insurance_medical_carriers_screen_full_control"],
  "/setup/insurance/employers": ["setup_insurance_employers_screen_view_only", "setup_insurance_employers_screen_full_control"],
  "/setup/lab-tracking/labs": ["setup_labs_screen_view_only", "setup_labs_screen_full_control"],
  "/setup/referrals/referral-sources": ["setup_referrals_screen_view_only", "setup_referrals_screen_full_control"],
  "/setup/procedure-codes/procedure-codes": ["setup_procedure_codes_screen_view_only", "setup_procedure_codes_screen_full_control"],
  "/setup/procedure-codes/explosion-codes": ["setup_explosion_codes_screen_view_only", "setup_explosion_codes_screen_full_control"],
  "/setup/procedure-codes/icd-codes": ["setup_icd_codes_screen_view_only", "setup_icd_codes_screen_full_control"],
  "/setup/procedure-codes/modifier-codes": ["setup_modifier_codes_screen_view_only", "setup_modifier_codes_screen_full_control"],
  "/setup/procedure-codes/place-of-service": ["setup_place_of_service_codes_screen_view_only", "setup_place_of_service_codes_screen_full_control"],
  "/setup/procedure-codes/type-of-service": ["setup_type_of_service_codes_screen_view_only", "setup_type_of_service_codes_screen_full_control"],
  "/setup/fee-schedules/fee-schedule-setup": ["setup_fee_schedules_screen_view_only", "setup_fee_schedules_screen_full_control"],
  "/setup/fee-schedules/fee-schedule-assignments": ["setup_fee_schedules_assignments_screen_view_only", "setup_fee_schedules_assignments_screen_full_control"],
  "/setup/charting/colors": ["setup_charting_color_screen_view_only", "setup_charting_color_screen_full_control"],
  "/setup/charting/materials": ["setup_chart_materials_screen_view_only", "setup_chart_materials_screen_full_control"],
  "/setup/charting/per-use-templates": ["setup_perio_setup_template_screen_full_control"],
  "/setup/pick-list/manage": ["setup_picklist_full_control"],
  "/setup/notes-macros/create": ["setup_notes_macros_view_only", "setup_notes_macros_full_control"],
  "/setup/medical/medical-alerts": ["setup_medical_alerts_view_only", "setup_medical_alerts_screen_full_control"],
  "/setup/medical/medical-questionnaire": ["setup_medical_questionnaire_view_only", "setup_medical_questionnaire_full_control"],
  "/setup/medical/dental-questionnaire": ["setup_dental_questionnaire_view_only", "setup_dental_questionnaire_full_control"],
  "/setup/prescriptions/prescription-setup": ["setup_prescriptions_screen_view_only", "setup_prescriptions_screen_full_control"],
  "/setup/custom-toolbar/configure": ["setup_security_custom_toolbar_screen_view_only", "setup_security_custom_toolbar_screen_full_control"],
};

/** Recursively drop nav leaves the user lacks the right for, and any group left
 *  with no visible children. Leaves with no mapping are kept (default-allow). */
function filterNavByRights(items: any[], hasAny: (codes: RightCode[]) => boolean): any[] {
  const out: any[] = [];
  for (const item of items) {
    if (Array.isArray(item?.submenu)) {
      const kids = filterNavByRights(item.submenu, hasAny);
      if (kids.length > 0) out.push({ ...item, submenu: kids });
    } else {
      const codes = item?.path ? SETUP_NAV_RIGHTS[item.path] : undefined;
      if (!codes || hasAny(codes)) out.push(item);
    }
  }
  return out;
}

export interface GlobalNavProps {
  onLogout: () => void;
  currentOffice: string;
  setCurrentOffice: (office: string) => void;
}

/** Menu-item "path" that opens the Report an Issue dialog instead of navigating. */
const REPORT_ISSUE_SENTINEL = "__report_issue__";

// State management for multi-level menu navigation
interface MenuPathNode {
  menuKey: string;
  itemIndex: number;
  position: { top: number; left: number };
  items: any[];
}

// `currentOffice` / `setCurrentOffice` stay in the props contract for the ~80
// route elements that still pass them, but the nav reads the working office
// from useOfficeScope() and switches through it (guards, toasts, access).
export default function GlobalNav({ onLogout }: GlobalNavProps) {
  // Logging out while on the clock asks whether to clock out first.
  const logoutGuard = useLogoutClockGuard(onLogout);
  const navigate = useNavigate();
  const location = useLocation();
  const { hasAny } = useRights();
  const [showOfficeDropdown, setShowOfficeDropdown] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  
  // Get chat width to adjust GlobalNav position
  // GlobalNav is always within ChatProvider context (wraps Router)
  const { chatWidth } = useMessagingContext();

  // Report-an-Issue launcher (Help dropdown). GlobalNav renders inside
  // HelpProvider (see App.tsx), so this is always available.
  const { openReportIssue } = useHelp();

  // AppointNow online-booking requests — pending count drives the nav bell badge.
  const { pendingCount: appointNowPending } = useAppointNow();
  
  // CLICK-DRIVEN STATE MANAGEMENT
  const [activeDropdown, setActiveDropdown] = useState<string | null>(null);
  const [activeMenuPath, setActiveMenuPath] = useState<MenuPathNode[]>([]);
  
  // Track which submenu items are currently showing their submenus
  const [openSubmenus, setOpenSubmenus] = useState<{
    [key: string]: { items: any[]; position: { top: number; left: number } };
  }>({});

  const dropdownRefs = useRef<{
    [key: string]: HTMLDivElement | null;
  }>({});
  
  // Track portal submenu refs for outside click detection
  const submenuRefs = useRef<{
    [key: string]: HTMLDivElement | null;
  }>({});

  // Root element of the fixed nav. We measure its actual rendered height and
  // publish it to the `--app-nav-height` CSS variable so every page can reserve
  // the correct space regardless of breakpoint, wrapping, or zoom level. This is
  // the single source of truth that replaces the brittle hard-coded pt-[120px].
  const navRootRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = navRootRef.current;
    if (!el) return;

    const publishHeight = () => {
      // offsetHeight is in layout px — what pt-[var(--app-nav-height)] needs
      // under the root CSS zoom (getBoundingClientRect would be pre-zoomed).
      const h = el.offsetHeight;
      if (h > 0) {
        document.documentElement.style.setProperty("--app-nav-height", `${h}px`);
      }
    };

    publishHeight();

    const ro = new ResizeObserver(publishHeight);
    ro.observe(el);
    window.addEventListener("resize", publishHeight);

    return () => {
      ro.disconnect();
      window.removeEventListener("resize", publishHeight);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      let clickedInside = false;

      // Check if click is inside any main dropdown
      Object.values(dropdownRefs.current).forEach((ref) => {
        if (ref && ref.contains(target)) {
          clickedInside = true;
        }
      });

      // Check if click is inside any Portal submenu
      Object.values(submenuRefs.current).forEach((ref) => {
        if (ref && ref.contains(target)) {
          clickedInside = true;
        }
      });

      // Check if click is inside office dropdown
      const officeDropdownRef = dropdownRefs.current["office"];
      if (officeDropdownRef && officeDropdownRef.contains(target)) {
        clickedInside = true;
      }

      if (!clickedInside) {
        setActiveDropdown(null);
        setActiveMenuPath([]);
        setOpenSubmenus({}); // Close all Portal submenus
        setShowOfficeDropdown(false); // Close office dropdown
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () =>
      document.removeEventListener(
        "mousedown",
        handleClickOutside,
      );
  }, []);

  // Get Auth Context for current organization
  const { currentOrganization, user, organizations, activePatient } = useAuth();

  // Working office + the user's access set. "My offices" = the assignments
  // returned by /auth/me-full (home starred); "Other offices" = the rest of the
  // tenant, selectable with a coverage warning until the backend enforces
  // assignments — after that only privileged users see the group.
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

  const officeRowClass = (isSelected: boolean) =>
    `w-full text-left px-4 py-2 text-sm font-medium transition-colors flex items-center justify-between ${
      isSelected
        ? "bg-[#3A6EA5] text-white"
        : "text-[#1E293B] hover:bg-[#F7F9FC] hover:text-[#3A6EA5]"
    }`;

  // PATIENT DROPDOWN MENU (Patient Context)
  const patientMenuItems = [
    { label: "Search Patient", path: "/patient?switch=1", icon: Search },
    {
      label: "Add New Patient",
      path: "/patient/new",
      icon: UserPlus,
    },
    // --- Hidden per request: items below are commented out until needed ---
    // {
    //   label: "Add New Member",
    //   path: "/patient/member/new",
    //   icon: Users,
    // },
    // {
    //   label: "Add / Link Ortho Patient",
    //   path: "/patient/ortho/link",
    //   icon: Link2,
    // },
    { type: "divider" },
    {
      label: "Patient Overview",
      path: "/patient/:patientId/overview",
      icon: User,
    },
    // {
    //   label: "Patient Information",
    //   path: "/patient/:patientId/information",
    //   icon: FileText,
    // },
    // {
    //   label: "Responsible Party",
    //   path: "/patient/:patientId/responsible-party",
    //   icon: UserCheck,
    // },
    // {
    //   label: "Recall Due Dates",
    //   path: "/patient/:patientId/recall",
    //   icon: CalendarClock,
    // },
    // {
    //   label: "Medical History",
    //   path: "/patient/:patientId/medical",
    //   icon: Heart,
    // },
    // {
    //   label: "Prescriptions",
    //   path: "/patient/:patientId/prescriptions",
    //   icon: Pill,
    // },
    // {
    //   label: "Payment Plan",
    //   icon: Receipt,
    //   submenu: [
    //     {
    //       label: "Regular Payment Plan",
    //       path: "/patient/:patientId/payment-plan/regular",
    //     },
    //     {
    //       label: "Ortho Payment Plan",
    //       path: "/patient/:patientId/payment-plan/ortho",
    //     },
    //   ],
    // },
    // {
    //   label: "Insurance Information",
    //   icon: Shield,
    //   submenu: [
    //     {
    //       label: "Dental Insurance",
    //       submenu: [
    //         {
    //           label: "Primary Dental",
    //           path: "/patient/:patientId/insurance/dental/primary",
    //         },
    //         {
    //           label: "Secondary Dental",
    //           path: "/patient/:patientId/insurance/dental/secondary",
    //         },
    //         {
    //           label: "Tertiary Dental",
    //           path: "/patient/:patientId/insurance/dental/tertiary",
    //         },
    //         {
    //           label: "Quaternary Dental",
    //           path: "/patient/:patientId/insurance/dental/quaternary",
    //         },
    //       ],
    //     },
    //     {
    //       label: "Medical Insurance",
    //       submenu: [
    //         {
    //           label: "Primary Medical",
    //           path: "/patient/:patientId/insurance/medical/primary",
    //         },
    //         {
    //           label: "Secondary Medical",
    //           path: "/patient/:patientId/insurance/medical/secondary",
    //         },
    //         {
    //           label: "Tertiary Medical",
    //           path: "/patient/:patientId/insurance/medical/tertiary",
    //         },
    //       ],
    //     },
    //   ],
    // },
    // {
    //   label: "Insurance Fill-Out Forms",
    //   icon: FileText,
    //   submenu: [
    //     {
    //       label: "Dental Forms",
    //       path: "/patient/:patientId/insurance-forms/dental",
    //     },
    //     {
    //       label: "Medical Forms",
    //       path: "/patient/:patientId/insurance-forms/medical",
    //     },
    //   ],
    // },
    // {
    //   label: "Notes",
    //   path: "/patient/:patientId/notes",
    //   icon: ClipboardList,
    // },
    // {
    //   label: "Flash Alerts",
    //   path: "/patient/:patientId/flash-alerts",
    //   icon: AlertCircle,
    // },
    // {
    //   label: "Status Tracker",
    //   path: "/patient/:patientId/status-tracker",
    //   icon: Activity,
    // },
    // {
    //   label: "Caries Risk Assessment",
    //   path: "/patient/:patientId/caries-risk",
    //   icon: Target,
    // },
    // {
    //   label: "Basic Measurements",
    //   path: "/patient/:patientId/measurements",
    //   icon: Ruler,
    // },
    // { type: "divider" },
    // {
    //   label: "Email Patient",
    //   path: "/patient/:patientId/email",
    //   icon: Mail,
    // },
    // {
    //   label: "Change Patient Home Office",
    //   path: "/patient/:patientId/change-office",
    //   icon: Building2,
    // },
    // {
    //   label: "Assign to Restricted User",
    //   path: "/patient/:patientId/assign-restricted",
    //   icon: UserX,
    // },
    // {
    //   label: "Addresses",
    //   path: "/patient/:patientId/addresses",
    //   icon: MapPin,
    // },
    // {
    //   label: "Unclose Last Statement",
    //   path: "/patient/:patientId/unclose-statement",
    //   icon: RotateCcw,
    // },
    // {
    //   label: "Reallocate Account",
    //   path: "/patient/:patientId/reallocate",
    //   icon: Repeat,
    // },
    // { type: "divider" },
    // {
    //   label: "Online Registered Patients",
    //   icon: MonitorPlay,
    //   submenu: [
    //     {
    //       label: "New",
    //       path: "/patient/online-registered/new",
    //     },
    //     {
    //       label: "Existing",
    //       path: "/patient/online-registered/existing",
    //     },
    //     {
    //       label: "Unarchive",
    //       path: "/patient/online-registered/unarchive",
    //     },
    //   ],
    // },
    // {
    //   label: "Patient Portal Signups",
    //   path: "/patient/portal-signups",
    //   icon: Smartphone,
    // },
  ];

  // TRANSACTIONS DROPDOWN MENU (Patient Context)
  const transactionsMenuItems = [
    {
      label: "Transaction Entry",
      path: "/patient/:patientId/transaction",
      icon: CreditCard,
    },
    {
      label: "Insurance Payment",
      path: "/patient/:patientId/insurance-payment",
      icon: Shield,
    },
    {
      label: "Capitation Payment",
      path: "/patient/:patientId/capitation-payment",
      icon: Wallet,
    },
    {
      label: "Ledger",
      path: "/patient/:patientId/ledger",
      icon: FileSpreadsheet,
    },
    {
      label: "Treatment Plan",
      path: "/patient/:patientId/treatment-plan",
      icon: Clipboard,
    },
    {
      label: "Pre-Authorization List",
      path: "/patient/:patientId/preauth-list",
      icon: FileCheck,
    },
    {
      label: "Batch Patient Payment",
      path: "/transactions/batch-patient-payment",
      icon: Users,
    },
    {
      label: "Batch Insurance Payment",
      path: "/transactions/batch-insurance-payment",
      icon: Shield,
    },
  ];

  // CHARTING DROPDOWN MENU (Patient Context)
  const chartingMenuItems = [
    // --- Hidden per request: commented out until needed ---
    // {
    //   label: "Advanced Charting",
    //   path: "/patient/:patientId/advanced-charting",
    //   icon: Activity,
    // },
    {
      label: "Restorative Chart",
      path: "/patient/:patientId/restorative",
      icon: FileText,
    },
    {
      label: "Perio Chart",
      path: "/patient/:patientId/perio",
      icon: TrendingUp,
    },
    // {
    //   label: "Perio Chart (Old)",
    //   path: "/patient/:patientId/perio-old",
    //   icon: BarChart3,
    // },
  ];

  // REPORTS DROPDOWN MENU (Global Admin Context)
  // Only reports that are actually implemented are listed. Each entry maps to the
  // Reports dashboard or a working report screen (/reports/run/:id — see
  // src/components/reports/reportCatalog.ts). Legacy placeholder entries were removed.
  const reportsMenuItems = [
    {
      label: "Reports Dashboard",
      path: "/reports",
      icon: BarChart3,
    },
    { type: "divider" },
    {
      label: "Financial",
      icon: DollarSign,
      submenu: [
        { label: "Production Report", path: "/reports/run/production" },
        { label: "Collections Report", path: "/reports/run/collections" },
      ],
    },
    {
      label: "Patient",
      icon: Users,
      submenu: [{ label: "Patient List", path: "/reports/run/patient-list" }],
    },
    {
      label: "Appointment",
      icon: Calendar,
      submenu: [{ label: "Appointment Report", path: "/reports/run/appointments" }],
    },
    {
      label: "Clinical",
      icon: Stethoscope,
      submenu: [{ label: "Treatment Plan Report", path: "/reports/run/treatment-plans" }],
    },
    {
      label: "Insurance",
      icon: Shield,
      submenu: [{ label: "Insurance Claims Report", path: "/reports/run/insurance-claims" }],
    },
  ];

  // UTILITIES DROPDOWN MENU (Global Admin Context)
  const utilitiesMenuItems = [
    {
      label: "Batch & Claims",
      icon: Package,
      submenu: [
        {
          label: "Batch Claims Processing – EClaims (New)",
          path: "/utilities/batch-claims/eclaims-new",
        },
        {
          label:
            "Batch Claims Processing – Paper / Med EClaims",
          path: "/utilities/batch-claims/paper-med",
        },
        {
          label: "EClaims Management",
          path: "/utilities/batch-claims/eclaims-management",
        },
        {
          label: "Batch Eligibility",
          path: "/utilities/batch-claims/batch-eligibility",
        },
        {
          label: "Close Out Managed Care Claims",
          path: "/utilities/batch-claims/close-out-managed-care",
        },
        {
          label: "Referral Management",
          path: "/utilities/batch-claims/referral-management",
        },
      ],
    },
    {
      label: "Generate Contract Charges",
      icon: Receipt,
      submenu: [
        {
          label: "Ortho Payment Plan",
          path: "/utilities/generate-contract-charges/ortho-payment-plan",
        },
        {
          label: "Regular Payment Plan",
          path: "/utilities/generate-contract-charges/regular-payment-plan",
        },
        {
          label: "By Practice",
          path: "/utilities/generate-contract-charges/by-practice",
        },
      ],
    },
    {
      label: "Insurance / Procedure",
      icon: Shield,
      submenu: [
        {
          label: "Consolidate Duplicate Plans",
          path: "/utilities/insurance-procedure/consolidate-duplicate-plans",
        },
        {
          label: "Consolidate Duplicate Carriers",
          path: "/utilities/insurance-procedure/consolidate-duplicate-carriers",
        },
        {
          label: "New Plan Assignment",
          path: "/utilities/insurance-procedure/new-plan-assignment",
        },
        {
          label: "Procedure Code Replace",
          path: "/utilities/insurance-procedure/procedure-code-replace",
        },
        {
          label: "Coverage Category Copy",
          path: "/utilities/insurance-procedure/coverage-category-copy",
        },
      ],
    },
    {
      label: "Copy / Move / Change PGID Setup Data",
      icon: Database,
      submenu: [
        {
          label: "Change Future Appointments",
          path: "/utilities/pgid/change-future-appointments",
        },
        {
          label: "Data Conversion Mapping",
          path: "/utilities/pgid/data-conversion-mapping",
        },
        {
          label: "Change Patient Fee Schedule",
          path: "/utilities/pgid/change-patient-fee-schedule",
        },
        {
          label: "Change Patient Home Office",
          path: "/utilities/pgid/change-patient-home-office",
        },
      ],
    },
    {
      label: "Office Specific",
      icon: Building2,
      submenu: [
        {
          label: "Access Dental",
          submenu: [
            {
              label: "Direct Claims",
              path: "/utilities/office-specific/access-dental/direct-claims",
            },
            {
              label: "Encounter Info for Capitation Plans",
              path: "/utilities/office-specific/access-dental/encounter-info-cap-plans",
            },
          ],
        },
        {
          label: "DHA - Managed Care Claim Reset",
          path: "/utilities/office-specific/dha",
        },
        {
          label: "Universal",
          submenu: [
            {
              label: "Download 837D",
              path: "/utilities/office-specific/universal/download-837d",
            },
            {
              label: "Encounter Info for Capitation Plans",
              path: "/utilities/office-specific/universal/encounter-info",
            },
            {
              label: "837 Format (Generic)",
              path: "/utilities/office-specific/universal/837-format-generic",
            },
            {
              label: "837 Carrier Setup",
              path: "/utilities/office-specific/universal/837-carrier-setup",
            },
            {
              label: "837 Format",
              path: "/utilities/office-specific/universal/837-format",
            },
            {
              label: "Text Format",
              path: "/utilities/office-specific/universal/text-format",
            },
          ],
        },
        {
          label: "CS Benefits - Import Patients",
          path: "/utilities/office-specific/cs-benefits",
        },
        {
          label: "DCA",
          submenu: [
            {
              label: "NetSuite Download",
              path: "/utilities/office-specific/dca/netsuite-download",
            },
            {
              label: "Close Out Claims",
              path: "/utilities/office-specific/dca/close-out-claims",
            },
          ],
        },
        {
          label: "Corro Maduro",
          path: "/utilities/office-specific/corro-maduro",
        },
      ],
    },
    {
      label: "User Functions",
      icon: UserCog,
      submenu: [
        {
          label: "Tickler",
          path: "/utilities/user-functions/tickler",
        },
        {
          label: "TimeClock",
          path: "/time-clock",
        },
        {
          label: "TimeClock Editor & Report",
          path: "/time-clock/report",
        },
      ],
    },
    {
      label: "Fee Schedule",
      path: "/utilities/fee-schedule",
      icon: DollarSign,
    },
    {
      label: "Fee Schedule Excel Template",
      path: "/utilities/fee-schedule-excel",
      icon: FileSpreadsheet,
    },
    {
      label: "Televox",
      icon: Phone,
      submenu: [
        {
          label: "Televox Appointments Download",
          path: "/utilities/televox/appointments-download",
        },
      ],
    },
    {
      label: "Third-Party / Integrations",
      icon: Globe,
      submenu: [
        {
          label: "Transworld",
          path: "/utilities/integrations/transworld",
        },
        {
          label: "DPS Insurance Verifications",
          path: "/utilities/integrations/dps-insurance",
        },
        {
          label: "Denticon Download",
          path: "/utilities/integrations/denticon-download",
        },
      ],
    },
    {
      label: "Launch",
      icon: Zap,
      submenu: [
        {
          label: "AppointNow",
          path: "/appointnow/requests",
        },
        {
          label: "Automated Campaigns",
          path: "/utilities/launch/automated-campaigns",
        },
        {
          label: "Dentilytics Basic",
          path: "/utilities/launch/dentilytics",
        },
        {
          label: "Dentiray Classic",
          path: "/utilities/launch/dentiray",
        },
        {
          label: "Launch Imaging System – ApteryxDCV",
          path: "/utilities/launch/apteryx-dcv",
        },
        {
          label: "Launch Imaging System 2 – XVWeb",
          path: "/utilities/launch/xvw-web",
        },
      ],
    },
  ];

  // SETUP DROPDOWN MENU (Strict Admin Context)
  const setupMenuItems = [
    {
      label: "Account Info",
      path: "/setup/account-info",
      icon: User,
    },
    // Tenant option (Super Admin Only) - conditionally rendered
    ...(user?.role === "owner" || user?.email?.toLowerCase().includes("superadmin")
      ? [
          {
            label: "Tenant",
            path: "/setup/tenant",
            icon: Globe,
          },
        ]
      : []),
    {
      label: "Offices",
      icon: Building2,
      submenu: [
        {
          label: "Office Setup",
          path: "/setup/offices/office-setup",
        },
        {
          label: "Office Assignment",
          path: "/setup/offices/office-assignment",
        },
        // {
        //   label: "Vendor API Settings (Legacy)",
        //   path: "/setup/offices/vendor-api-settings-legacy",
        // },
        // {
        //   label: "Vendor API Settings (New)",
        //   path: "/setup/offices/vendor-api-settings-new",
        // },
      ],
    },
    // {
    //   label: "Office Groups",
    //   icon: Layers,
    //   submenu: [
    //     {
    //       label: "Manage Office Groups",
    //       path: "/setup/office-groups/manage",
    //     },
    //     {
    //       label: "Assign Offices to Groups",
    //       path: "/setup/office-groups/assign",
    //     },
    //   ],
    // },
    {
      label: "Security",
      icon: Lock,
      submenu: [
        { label: "Users", path: "/setup/security/users" },
        { label: "Groups", path: "/setup/security/groups" },
        // "Change My Password" removed: own password is changed on My Page only (RBAC).
      ],
    },
    {
      label: "Devices",
      icon: Usb,
      submenu: [
        { label: "Signature Pad (Topaz)", path: "/setup/devices/signature-pad" },
      ],
    },
    {
      label: "Providers",
      icon: Stethoscope,
      submenu: [
        {
          label: "Provider Setup",
          path: "/setup/providers/provider-setup",
        },
        // {
        //   label: "Per Office Settings",
        //   path: "/setup/providers/per-office-settings",
        // },
      ],
    },
    {
      label: "Insurance",
      icon: Shield,
      submenu: [
        {
          label: "Dashboard",
          path: "/setup/insurance/dashboard",
        },
        {
          label: "Insurance Plans",
          path: "/setup/insurance/insurance-plans",
        },
        {
          label: "Custom Coverage",
          path: "/setup/insurance/custom-coverage",
        },
        {
          label: "Dental Carriers",
          path: "/setup/insurance/dental-carriers",
        },
        {
          label: "Medical Carriers",
          path: "/setup/insurance/medical-carriers",
        },
        // {
        //   label: "Employees",
        //   path: "/setup/insurance/employees",
        // },
        {
          label: "Employers",
          path: "/setup/insurance/employers",
        },
      ],
    },
    {
      label: "Lab Tracking",
      icon: FlaskConical,
      submenu: [
        {
          label: "Labs",
          path: "/setup/lab-tracking/labs",
        },
      ],
    },
    {
      label: "Referrals",
      icon: Network,
      submenu: [
        {
          label: "Referral Sources",
          path: "/setup/referrals/referral-sources",
        },
        // {
        //   label: "Custom Demographics",
        //   path: "/setup/referrals/custom-demographics",
        // },
      ],
    },
    {
      label: "Procedure Codes",
      icon: FileSpreadsheet,
      submenu: [
        {
          label: "Procedure Codes",
          path: "/setup/procedure-codes/procedure-codes",
        },
        {
          label: "Explosion Codes",
          path: "/setup/procedure-codes/explosion-codes",
        },
        {
          label: "ICD Codes",
          path: "/setup/procedure-codes/icd-codes",
        },
        {
          label: "Modifier Codes",
          path: "/setup/procedure-codes/modifier-codes",
        },
        {
          label: "Place of Service",
          path: "/setup/procedure-codes/place-of-service",
        },
        {
          label: "Type of Service",
          path: "/setup/procedure-codes/type-of-service",
        },
        // {
        //   label: "CDT to CPT",
        //   path: "/setup/procedure-codes/cdt-to-cpt",
        // },
        // {
        //   label: "CPT to ICD",
        //   path: "/setup/procedure-codes/cpt-to-icd",
        // },
        // {
        //   label: "CDT to ICD",
        //   path: "/setup/procedure-codes/cdt-to-icd",
        // },
      ],
    },
    {
      label: "Fee Schedules",
      icon: DollarSign,
      submenu: [
        {
          label: "Fee Schedule Setup",
          path: "/setup/fee-schedules/fee-schedule-setup",
        },
        {
          label: "Fee Schedule Assignments",
          path: "/setup/fee-schedules/fee-schedule-assignments",
        },
      ],
    },
    {
      label: "Charting",
      icon: Activity,
      submenu: [
        { label: "Colors", path: "/setup/charting/colors" },
        {
          label: "Materials",
          path: "/setup/charting/materials",
        },
        {
          label: "Perio Setup Templates",
          path: "/setup/charting/per-use-templates",
        },
      ],
    },
    {
      label: "Pick List",
      icon: ListChecks,
      submenu: [
        {
          label: "Manage Pick Lists",
          path: "/setup/pick-list/manage",
        },
        // {
        //   label: "Custom Pick Lists",
        //   path: "/setup/pick-list/custom",
        // },
      ],
    },
    {
      label: "Notes Macros",
      icon: FileEdit,
      submenu: [
        {
          label: "Create Notes Macros",
          path: "/setup/notes-macros/create",
        },
        // {
        //   label: "Manage Macros",
        //   path: "/setup/notes-macros/manage",
        // },
      ],
    },
    {
      label: "Medical Setup",
      icon: Stethoscope,
      submenu: [
        {
          label: "Medical Alerts",
          path: "/setup/medical/medical-alerts",
        },
        {
          label: "Medical Questionnaire",
          path: "/setup/medical/medical-questionnaire",
        },
        {
          label: "Dental Questionnaire",
          path: "/setup/medical/dental-questionnaire",
        },
      ],
    },
    // {
    //   label: "Scheduler",
    //   icon: Calendar,
    //   submenu: [
    //     {
    //       label: "Scheduler View",
    //       path: "/setup/scheduler/scheduler-view",
    //     },
    //     {
    //       label: "Scheduler Template",
    //       path: "/setup/scheduler/scheduler-template",
    //     },
    //   ],
    // },
    // {
    //   label: "Collection Agencies",
    //   icon: Briefcase,
    //   submenu: [
    //     {
    //       label: "Agency Setup",
    //       path: "/setup/collection-agencies/agency-setup",
    //     },
    //     {
    //       label: "Assign Accounts",
    //       path: "/setup/collection-agencies/assign-accounts",
    //     },
    //   ],
    // },
    {
      label: "Prescriptions",
      icon: Pill,
      submenu: [
        {
          label: "Prescription Setup",
          path: "/setup/prescriptions/prescription-setup",
        },
        // "Common Prescriptions" was a duplicate of the same single screen — collapsed
        // to one option so Prescriptions renders as a direct link.
        // {
        //   label: "Common Prescriptions",
        //   path: "/setup/prescriptions/common",
        // },
      ],
    },
    // {
    //   label: "Labs",
    //   icon: Activity,
    //   submenu: [
    //     { label: "Lab Setup", path: "/setup/labs/lab-setup" },
    //     {
    //       label: "Lab Assignments",
    //       path: "/setup/labs/lab-assignments",
    //     },
    //   ],
    // },
    // {
    //   label: "Payment / Adjustment Types",
    //   icon: DollarSign,
    //   submenu: [
    //     {
    //       label: "Payment Types",
    //       path: "/setup/payment-adjustment/payment-types",
    //     },
    //     {
    //       label: "Adjustment Types",
    //       path: "/setup/payment-adjustment/adjustment-types",
    //     },
    //   ],
    // },
    {
      label: "Custom Toolbar",
      icon: Settings,
      submenu: [
        {
          label: "Configure Toolbar",
          path: "/setup/custom-toolbar/configure",
        },
        // {
        //   label: "Reset to Default",
        //   path: "/setup/custom-toolbar/reset",
        // },
      ],
    },
    // {
    //   label: "Misc Setups",
    //   icon: Settings,
    //   submenu: [
    //     {
    //       label: "Collection Letters Setup",
    //       path: "/setup/misc/collection-letters",
    //     },
    //     { label: "Close Out", path: "/setup/misc/close-out" },
    //     {
    //       label: "Dentiray Classic Setup",
    //       path: "/setup/misc/dentiray-classic",
    //     },
    //   ],
    // },
  ];

  // RBAC: Setup items the current user may see (view-or-full per screen). Unmapped
  // leaves stay; empty groups drop. Dark kill-switch → everything visible.
  const visibleSetupItems = filterNavByRights(setupMenuItems, hasAny);

  // HELP DROPDOWN MENU
  // Modernized: a single Help Center hub + a prominent Report an Issue action
  // (files a tracked Jira ticket). Legacy links (Remote Support, Payer ID lists,
  // Learning Center, My Invoices, About…) were removed. Category links deep-link
  // into the Help Center via ?tab=. REPORT_ISSUE_SENTINEL opens the ticket dialog.
  const helpMenuItems = [
    {
      label: "Help Center",
      path: "/help",
      icon: LifeBuoy,
    },
    {
      label: "Report an Issue",
      path: REPORT_ISSUE_SENTINEL,
      icon: Bug,
    },
    { type: "divider" },
    {
      label: "User Guides",
      path: "/help?tab=guides",
      icon: BookOpen,
    },
    {
      label: "FAQs",
      path: "/help?tab=faqs",
      icon: HelpCircle,
    },
    {
      label: "Troubleshooting",
      path: "/help?tab=troubleshooting",
      icon: Wrench,
    },
    {
      label: "Release Notes",
      path: "/help?tab=release-notes",
      icon: FileText,
    },
    {
      label: "Contact Support",
      path: "/help?tab=contact",
      icon: MessageCircle,
    },
  ];

  const handleNavClick = (path: string) => {
    // Report an Issue opens the global ticket dialog rather than navigating.
    if (path === REPORT_ISSUE_SENTINEL) {
      openReportIssue();
      setActiveDropdown(null);
      setActiveMenuPath([]);
      setOpenSubmenus({});
      return;
    }
    // Patient-scoped paths resolve against the persistent default patient. We
    // only fall through to the search picker when no patient has ever been
    // selected — never an interrupting prompt.
    if (path.includes(":patientId")) {
      if (activePatient?.id) {
        navigate(path.replace(":patientId", activePatient.id));
      } else {
        navigate("/patient?switch=1");
      }
    } else {
      navigate(path);
    }
    setActiveDropdown(null);
    setActiveMenuPath([]);
  };

  const handleSchedulerClick = () => {
    navigate("/scheduler");
    setActiveDropdown(null);
    setActiveMenuPath([]);
  };

  const toggleDropdown = (menu: string) => {
    setActiveDropdown(activeDropdown === menu ? null : menu);
    setOpenSubmenus({}); // Clear all submenus when toggling main dropdown
  };

  const handleSubmenuClick = (
    e: React.MouseEvent,
    item: any,
    submenuKey: string
  ) => {
    e.stopPropagation();
    
    const rect = layoutRect(e.currentTarget)!;
    
    // If submenu is already open, close it
    if (openSubmenus[submenuKey]) {
      const newOpenSubmenus = { ...openSubmenus };
      delete newOpenSubmenus[submenuKey];
      setOpenSubmenus(newOpenSubmenus);
    } else {
      // Close all other submenus and open this one
      setOpenSubmenus({
        [submenuKey]: {
          items: item.submenu,
          position: {
            top: rect.top,
            left: rect.right + 8,
          },
        },
      });
    }
  };

  const renderSubmenu = (
    items: any[],
    level: number = 0,
    parentKey: string = "",
    collapseSingle: boolean = false,
  ) => {
    return (
      <div className={`${level === 0 ? "py-1" : ""}`}>
        {items.map((item, index) => {
          const submenuKey = `${parentKey}-${index}`;

          if (item.type === "divider") {
            return (
              <div
                key={index}
                className="h-px bg-slate-200 my-1"
              />
            );
          }

          if (item.submenu) {
            // When a parent has a single leaf option, render it as a direct link
            // (parent label/icon, no drill-down) instead of a secondary flyout.
            const leafChildren = item.submenu.filter(
              (c: any) => c && c.type !== "divider" && c.path && !c.submenu,
            );
            if (collapseSingle && item.submenu.length === 1 && leafChildren.length === 1) {
              const only = leafChildren[0];
              return (
                <button
                  key={index}
                  onClick={() => handleNavClick(only.path)}
                  className="w-full flex items-center gap-2 px-4 py-2 text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
                >
                  {item.icon && <item.icon className="w-4 h-4" />}
                  <span className="font-medium">{item.label}</span>
                </button>
              );
            }

            const isOpen = !!openSubmenus[submenuKey];
            
            return (
              <div
                key={index}
                className="relative"
              >
                <button
                  onClick={(e) => handleSubmenuClick(e, item, submenuKey)}
                  className={`w-full flex items-center justify-between px-4 py-2 text-sm transition-colors ${
                    isOpen
                      ? "bg-blue-50 text-blue-700"
                      : "text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {item.icon && (
                      <item.icon className="w-4 h-4" />
                    )}
                    <span className="font-medium">
                      {item.label}
                    </span>
                  </div>
                  <ChevronDown className="w-4 h-4 -rotate-90" />
                </button>
              </div>
            );
          }

          return (
            <button
              key={index}
              onClick={() => handleNavClick(item.path)}
              className="w-full flex items-center gap-2 px-4 py-2 text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
            >
              {item.icon && <item.icon className="w-4 h-4" />}
              <span className="font-medium">{item.label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  const handleTransactionsClick = () => {
    if (activePatient?.id) {
      navigate(`/patient/${activePatient.id}/transaction`);
    } else {
      navigate("/patient?switch=1");
    }
    setActiveDropdown(null);
    setActiveMenuPath([]);
  };

  const handleChartingClick = () => {
    if (activePatient?.id) {
      navigate(`/patient/${activePatient.id}/advanced-charting`);
    } else {
      navigate("/patient?switch=1");
    }
    setActiveDropdown(null);
    setActiveMenuPath([]);
  };

  return (
    <div
      ref={navRootRef}
      className="app-global-nav bg-gradient-to-r from-[#1F3A5F] to-[#2d5080] border-b-2 border-[#162942] shadow-lg fixed top-0 left-0 z-50"
      style={{
        right: `${chatWidth}px`,
        transition: 'right 0.3s ease-in-out',
      }}
    >
      {/* Top Bar */}
      <div className="px-4 py-2 md:px-6 md:py-3 flex items-center justify-between border-b border-white/10">
        {/* Logo & System Name */}
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-white/20 backdrop-blur-sm flex items-center justify-center shadow-md">
              <Activity
                className="w-6 h-6 text-white"
                strokeWidth={2.5}
              />
            </div>
            {/* <div>
              <h1 className="text-lg font-bold text-white">DentalPMS</h1>
              <p className="text-xs text-white/70">Practice Management System</p>
            </div> */}
            <div
              onClick={() => navigate("/dashboard")}
              className="cursor-pointer select-none"
            >
              <h1 className="text-lg font-bold text-white hover:underline">
                Reckon Dental
              </h1>
              <p className="text-xs text-white/70 hover:text-white">
                Practice Management System
              </p>
            </div>
          </div>
        </div>

        {/* Office Selector & Organization Switcher */}
        <div className="flex items-center gap-3">
          {/* Time clock: punch in / out (every signed-in user) */}
          <TimeClockButton />

          {/* Direct Messaging launcher (opens the slide-in panel) */}
          <ChatLauncher />

          {/* Patient SMS replies for the working office (opens the patient's Messages screen) */}
          <SmsReplyBell />

          {/* Report an Issue (opens the global support-ticket dialog) */}
          <ReportIssueButton />

          {/* AppointNow: incoming online-booking requests */}
          <button
            onClick={() => navigate("/appointnow/requests")}
            title="AppointNow booking requests"
            aria-label="AppointNow booking requests"
            className="relative flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 border border-white/30 transition-all backdrop-blur-sm"
          >
            <Bell className="w-5 h-5 text-white" strokeWidth={2} />
            {appointNowPending > 0 && (
              <span className="absolute -top-1.5 -right-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#EF4444] px-1 text-[11px] font-bold text-white shadow">
                {appointNowPending > 99 ? "99+" : appointNowPending}
              </span>
            )}
          </button>

          {/* OWNER-ONLY: Organization Switcher */}
          <OrganizationSwitcher />

          {/* Office Selector (available to all users) */}
          <div
            className="relative"
            ref={(el) => {
              dropdownRefs.current["office"] = el;
            }}
          >
            <button
              onClick={() =>
                setShowOfficeDropdown(!showOfficeDropdown)
              }
              className="flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 rounded-lg border border-white/30 transition-all backdrop-blur-sm"
            >
              <Building2
                className="w-5 h-5 text-white"
                strokeWidth={2}
              />
              <div className="flex flex-col items-start">
                <span className="text-xs font-semibold text-white/70 uppercase tracking-wide">
                  Office
                </span>
                <span className="font-bold text-white text-sm">
                  {currentOfficeName}
                </span>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-white transition-transform ${showOfficeDropdown ? "rotate-180" : ""}`}
                strokeWidth={2}
              />
            </button>
            {showOfficeDropdown && (
              <div className="absolute top-full right-0 mt-2 w-80 bg-white border-2 border-[#E2E8F0] rounded-lg shadow-xl z-50 max-h-96 overflow-y-auto">
                <div className="py-1">
                  {scope.office_options_loading && myOffices.length === 0 ? (
                    <div className="px-4 py-4 text-center">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto text-[#3A6EA5]" />
                      <p className="text-xs text-[#64748B] mt-2">Loading offices...</p>
                    </div>
                  ) : myOffices.length === 0 && otherOffices.length === 0 ? (
                    <div className="px-4 py-2 text-sm text-[#64748B]">
                      No offices available
                    </div>
                  ) : (
                    <>
                      {myOffices.length > 0 && (
                        <>
                          <div className="px-4 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                            My offices
                          </div>
                          {myOffices.map((office) => {
                            const id = officeKeyToId(office.id);
                            const isSelected = id != null && id === scope.office_id;
                            const isHome = id != null && id === scope.home_office_id;
                            return (
                              <button
                                key={office.id}
                                onClick={() => {
                                  if (id != null) void scope.switchOffice(id);
                                  setShowOfficeDropdown(false);
                                }}
                                className={officeRowClass(isSelected)}
                              >
                                {/* Prefer the tenant catalog name (OfficeRead.name is
                                    required) over the me-full assignment name (nullable),
                                    so the row never prints the raw "OFF-<id>" key. */}
                                <span>
                                  {scope.office_options.find((o) => o.id === id)?.name ||
                                    office.name ||
                                    office.id}
                                </span>
                                {isHome && (
                                  <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide opacity-70">
                                    Home
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </>
                      )}
                      {showOtherOffices && otherOffices.length > 0 && (
                        <>
                          <div
                            className={`px-4 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-[#64748B] ${
                              myOffices.length > 0 ? "border-t border-[#E2E8F0] mt-1" : ""
                            }`}
                          >
                            {myOffices.length > 0 ? "Other offices (coverage)" : "All offices"}
                          </div>
                          {otherOffices.map((office) => (
                            <button
                              key={office.key}
                              onClick={() => {
                                void scope.switchOffice(office.id);
                                setShowOfficeDropdown(false);
                              }}
                              className={officeRowClass(office.id === scope.office_id)}
                            >
                              <span>{office.name}</span>
                            </button>
                          ))}
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Navigation */}
      <div className="px-4 py-1 md:px-6 md:py-2 flex items-center gap-1 overflow-x-auto whitespace-nowrap scrollbar-thin [&>*]:flex-shrink-0">
        {/* Scheduler - No Dropdown */}
        <button
          onClick={handleSchedulerClick}
          className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
        >
          <Calendar className="w-5 h-5" strokeWidth={2} />
          Scheduler
        </button>

        {/* Patient - Dropdown */}
        <div
          className="relative"
          ref={(el) => {
            dropdownRefs.current["patient"] = el;
          }}
        >
          <button
            onClick={() => toggleDropdown("patient")}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
          >
            <Users className="w-5 h-5" strokeWidth={2} />
            Patient
            <ChevronDown
              className={`w-4 h-4 transition-transform ${activeDropdown === "patient" ? "rotate-180" : ""}`}
              strokeWidth={2}
            />
          </button>
          {activeDropdown === "patient" && (
            <div className="fixed mt-1 min-w-[280px] bg-white border-2 border-[#E2E8F0] rounded-lg shadow-xl overflow-hidden" style={{ zIndex: 9999, top: layoutRect(dropdownRefs.current["patient"])?.bottom, left: layoutRect(dropdownRefs.current["patient"])?.left }}>
              <div className="max-h-[calc(var(--vh)*80)] overflow-y-auto">
                {renderSubmenu(patientMenuItems)}
              </div>
            </div>
          )}
        </div>

        {/* Transactions - Dropdown (Patient Context) */}
        <div
          className="relative"
          ref={(el) => {
            dropdownRefs.current["transactions"] = el;
          }}
        >
          <button
            onClick={() => toggleDropdown("transactions")}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
          >
            <CreditCard className="w-5 h-5" strokeWidth={2} />
            Transactions
            <ChevronDown
              className={`w-4 h-4 transition-transform ${activeDropdown === "transactions" ? "rotate-180" : ""}`}
              strokeWidth={2}
            />
          </button>
          {activeDropdown === "transactions" && (
            <div className="fixed mt-1 min-w-[280px] bg-white border-2 border-[#E2E8F0] rounded-lg shadow-xl overflow-hidden" style={{ zIndex: 9999, top: layoutRect(dropdownRefs.current["transactions"])?.bottom, left: layoutRect(dropdownRefs.current["transactions"])?.left }}>
              <div className="max-h-[calc(var(--vh)*80)] overflow-y-auto">
                {renderSubmenu(transactionsMenuItems)}
              </div>
            </div>
          )}
        </div>

        {/* Charting - Dropdown (Patient Context) */}
        <div
          className="relative"
          ref={(el) => {
            dropdownRefs.current["charting"] = el;
          }}
        >
          <button
            onClick={() => toggleDropdown("charting")}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
          >
            <FileText className="w-5 h-5" strokeWidth={2} />
            Charting
            <ChevronDown
              className={`w-4 h-4 transition-transform ${activeDropdown === "charting" ? "rotate-180" : ""}`}
              strokeWidth={2}
            />
          </button>
          {activeDropdown === "charting" && (
            <div className="fixed mt-1 min-w-[280px] bg-white border-2 border-[#E2E8F0] rounded-lg shadow-xl overflow-hidden" style={{ zIndex: 9999, top: layoutRect(dropdownRefs.current["charting"])?.bottom, left: layoutRect(dropdownRefs.current["charting"])?.left }}>
              <div className="max-h-[calc(var(--vh)*80)] overflow-y-auto">
                {renderSubmenu(chartingMenuItems)}
              </div>
            </div>
          )}
        </div>

        {/* Reports - Dropdown */}
        <div
          className="relative"
          ref={(el) => {
            dropdownRefs.current["reports"] = el;
          }}
        >
          <button
            onClick={() => toggleDropdown("reports")}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
          >
            <BarChart3 className="w-5 h-5" strokeWidth={2} />
            Reports
            <ChevronDown
              className={`w-4 h-4 transition-transform ${activeDropdown === "reports" ? "rotate-180" : ""}`}
              strokeWidth={2}
            />
          </button>
          {activeDropdown === "reports" && (
            <div className="fixed mt-1 min-w-[280px] bg-white border-2 border-[#E2E8F0] rounded-lg shadow-xl overflow-hidden" style={{ zIndex: 9999, top: layoutRect(dropdownRefs.current["reports"])?.bottom, left: layoutRect(dropdownRefs.current["reports"])?.left }}>
              <div className="max-h-[calc(var(--vh)*80)] overflow-y-auto">
                {renderSubmenu(reportsMenuItems)}
              </div>
            </div>
          )}
        </div>

        {/* Utilities - Dropdown */}
        <div
          className="relative"
          ref={(el) => {
            dropdownRefs.current["utilities"] = el;
          }}
        >
          <button
            onClick={() => toggleDropdown("utilities")}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
          >
            <Wrench className="w-5 h-5" strokeWidth={2} />
            Utilities
            <ChevronDown
              className={`w-4 h-4 transition-transform ${activeDropdown === "utilities" ? "rotate-180" : ""}`}
              strokeWidth={2}
            />
          </button>
          {activeDropdown === "utilities" && (
            <div className="fixed mt-1 min-w-[320px] bg-white border-2 border-[#E2E8F0] rounded-lg shadow-xl overflow-hidden" style={{ zIndex: 9999, top: layoutRect(dropdownRefs.current["utilities"])?.bottom, left: layoutRect(dropdownRefs.current["utilities"])?.left }}>
              <div className="max-h-[calc(var(--vh)*80)] overflow-y-auto">
                {renderSubmenu(utilitiesMenuItems)}
              </div>
            </div>
          )}
        </div>

        {/* Setup - Dropdown — hidden entirely when the user has no Setup rights. */}
        {visibleSetupItems.length > 0 && (
        <div
          className="relative"
          ref={(el) => {
            dropdownRefs.current["setup"] = el;
          }}
        >
          <button
            onClick={() => toggleDropdown("setup")}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
          >
            <Settings className="w-5 h-5" strokeWidth={2} />
            Setup
            <ChevronDown
              className={`w-4 h-4 transition-transform ${activeDropdown === "setup" ? "rotate-180" : ""}`}
              strokeWidth={2}
            />
          </button>
          {activeDropdown === "setup" && (
            <div className="fixed mt-1 min-w-[320px] bg-white border-2 border-[#E2E8F0] rounded-lg shadow-xl overflow-hidden" style={{ zIndex: 9999, top: layoutRect(dropdownRefs.current["setup"])?.bottom, left: layoutRect(dropdownRefs.current["setup"])?.left }}>
              <div className="max-h-[calc(var(--vh)*80)] overflow-y-auto">
                {renderSubmenu(visibleSetupItems, 0, "", true)}
              </div>
            </div>
          )}
        </div>
        )}

        {/* Help */}
        <div
          className="relative"
          ref={(el) => {
            dropdownRefs.current["help"] = el;
          }}
        >
          <button
            onClick={() => toggleDropdown("help")}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
          >
            <HelpCircle className="w-5 h-5" strokeWidth={2} />
            Help
            <ChevronDown
              className={`w-4 h-4 transition-transform ${activeDropdown === "help" ? "rotate-180" : ""}`}
              strokeWidth={2}
            />
          </button>
          {activeDropdown === "help" && (
            <div className="fixed mt-1 min-w-[280px] bg-white border-2 border-[#E2E8F0] rounded-lg shadow-xl overflow-hidden" style={{ zIndex: 9999, top: layoutRect(dropdownRefs.current["help"])?.bottom, left: layoutRect(dropdownRefs.current["help"])?.left }}>
              <div className="max-h-[calc(var(--vh)*80)] overflow-y-auto">
                {renderSubmenu(helpMenuItems)}
              </div>
            </div>
          )}
        </div>

        {/* My Page */}
        <button
          onClick={() => navigate("/my-page")}
          className="flex items-center gap-2 px-4 py-2 rounded-lg text-white/90 hover:bg-white/10 hover:text-white font-semibold transition-all"
        >
          <User className="w-5 h-5" strokeWidth={2} />
          My Page
        </button>

        {/* Logout */}
        <button
          onClick={logoutGuard.requestLogout}
          className="flex items-center gap-2 px-4 py-2 rounded-lg text-white hover:bg-[#EF4444] font-semibold transition-all ml-auto"
        >
          <LogOut className="w-5 h-5" strokeWidth={2} />
          Logout
        </button>
        {logoutGuard.dialog}
      </div>
      
      {/* Render Portal Submenus */}
      {Object.entries(openSubmenus).map(([key, submenu]) => (
        <SubmenuPortal
          key={key}
          items={submenu.items}
          position={submenu.position}
          onItemClick={(item, index) => {
            if (item.path) {
              handleNavClick(item.path);
              setOpenSubmenus({}); // Close all submenus
            } else if (item.submenu) {
              // This is a nested submenu - handle its click
              const newKey = `${key}-${index}`;
              const buttonElement = document.querySelector(
                `[data-submenu-key="${newKey}"]`
              ) as HTMLElement;
              if (buttonElement) {
                const rect = layoutRect(buttonElement)!;
                setOpenSubmenus({
                  [newKey]: {
                    items: item.submenu,
                    position: {
                      top: rect.top,
                      left: rect.right + 8,
                    },
                  },
                });
              }
            }
          }}
          activeSubmenuIndex={null}
          ref={(el) => {
            submenuRefs.current[key] = el;
          }}
        />
      ))}
    </div>
  );
}