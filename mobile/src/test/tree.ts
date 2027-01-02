import RootLayout from "../../app/_layout";
import Index from "../../app/index";
import Unsupported from "../../app/unsupported";
import AuthLayout from "../../app/(auth)/_layout";
import Login from "../../app/(auth)/login";
import MesswalaLayout from "../../app/(messwala)/_layout";
import Today from "../../app/(messwala)/today";
import MoreLayout from "../../app/(messwala)/more/_layout";
import More from "../../app/(messwala)/more/index";
import MoreAccount from "../../app/(messwala)/more/account";
import MoreAbout from "../../app/(messwala)/more/about";
import StudentsLayout from "../../app/(messwala)/students/_layout";
import Students from "../../app/(messwala)/students/index";
import StudentDetail from "../../app/(messwala)/students/[studentId]";
import BillingLayout from "../../app/(messwala)/billing/_layout";
import InventoryLayout from "../../app/(messwala)/inventory/_layout";
import Inventory from "../../app/(messwala)/inventory/index";
import InventoryItem from "../../app/(messwala)/inventory/[itemId]";
import AttendanceLayout from "../../app/(messwala)/attendance/_layout";
import Attendance from "../../app/(messwala)/attendance/index";
import KitchenLayout from "../../app/(kitchen)/_layout";
import KitchenToday from "../../app/(kitchen)/kitchen-today";
import KitchenCollect from "../../app/(kitchen)/kitchen-collect";
import KitchenMenu from "../../app/(kitchen)/kitchen-menu";
import KitchenMe from "../../app/(kitchen)/kitchen-me";
import StudentLogin from "../../app/(auth)/student-login";
import StudentLayout from "../../app/(student)/_layout";
import StudentHome from "../../app/(student)/student-home";
import StudentMenu from "../../app/(student)/student-menu";
import StudentBill from "../../app/(student)/student-bill";
import StudentPass from "../../app/(student)/student-pass";
import StudentAttendance from "../../app/(student)/student-attendance";
import StudentAddress from "../../app/(student)/student-address";
import StudentDelivery from "../../app/(student)/student-delivery";
import MenuLayout from "../../app/(messwala)/menu/_layout";
import MenuIndex from "../../app/(messwala)/menu/index";
import DeliveriesLayout from "../../app/(messwala)/deliveries/_layout";
import DeliveriesIndex from "../../app/(messwala)/deliveries/index";
import DeliveryTrip from "../../app/(messwala)/deliveries/[tripId]";
import NotifyLayout from "../../app/(messwala)/notify/_layout";
import NotifyIndex from "../../app/(messwala)/notify/index";
import MealRequestsLayout from "../../app/(messwala)/meal-requests/_layout";
import MealRequestsIndex from "../../app/(messwala)/meal-requests/index";
import ClosuresLayout from "../../app/(messwala)/closures/_layout";
import ClosuresIndex from "../../app/(messwala)/closures/index";
import NotificationsLayout from "../../app/(messwala)/notifications/_layout";
import NotificationsIndex from "../../app/(messwala)/notifications/index";
import KitchenNotifications from "../../app/(kitchen)/kitchen-notifications";
import ExpensesLayout from "../../app/(messwala)/expenses/_layout";
import ExpensesIndex from "../../app/(messwala)/expenses/index";
import ExpenseDetail from "../../app/(messwala)/expenses/[expenseId]";
import FeesLayout from "../../app/(messwala)/fees/_layout";
import FeesIndex from "../../app/(messwala)/fees/index";
import BillingPlans from "../../app/(messwala)/billing/plans";
import BillingPlanDetail from "../../app/(messwala)/billing/plan/[planId]";
import BillingItems from "../../app/(messwala)/billing/items";
import BillingPolicy from "../../app/(messwala)/billing/policy";
import BillingSubscriptions from "../../app/(messwala)/billing/subscriptions";
import BillingAdjustments from "../../app/(messwala)/billing/adjustments";
import BillingPlatformFee from "../../app/(messwala)/billing/aaharvatika-fee";
import InboxLayout from "../../app/(messwala)/inbox/_layout";
import InboxIndex from "../../app/(messwala)/inbox/index";
import WhatsAppLayout from "../../app/(messwala)/whatsapp/_layout";
import WhatsAppIndex from "../../app/(messwala)/whatsapp/index";
import GuestsLayout from "../../app/(messwala)/guests/_layout";
import GuestsIndex from "../../app/(messwala)/guests/index";
import GuestDetail from "../../app/(messwala)/guests/[guestId]";
import GuestPrices from "../../app/(messwala)/guests/prices";
import GuestRevenue from "../../app/(messwala)/guests/revenue";
import CollectionsLayout from "../../app/(messwala)/collections/_layout";
import CollectionsIndex from "../../app/(messwala)/collections/index";
import ShortagesLayout from "../../app/(messwala)/shortages/_layout";
import ShortagesIndex from "../../app/(messwala)/shortages/index";
import KitchenShortage from "../../app/(kitchen)/kitchen-shortage";
import MenuEdit from "../../app/(messwala)/menu/edit";
import MenuMealTypes from "../../app/(messwala)/menu/meal-types";
import MenuTemplates from "../../app/(messwala)/menu/templates";
import MenuTemplate from "../../app/(messwala)/menu/template";
import PartnerLayout from "../../app/(partner)/_layout";
import PartnerTrips from "../../app/(partner)/trips";
import PartnerTrip from "../../app/(partner)/trip/[tripId]";
import Billing from "../../app/(messwala)/billing/index";
import Account from "../../app/(messwala)/billing/account/[memberId]";
import Cycles from "../../app/(messwala)/billing/cycles/index";
import Cycle from "../../app/(messwala)/billing/cycles/[cycleId]";
import Statement from "../../app/(messwala)/billing/statement/[statementId]";

import StudentsJoining from "../../app/(messwala)/students/joining";
import StudentsImport from "../../app/(messwala)/students/import";
import MenuShare from "../../app/(messwala)/menu/share";
import MenuWithdraw from "../../app/(messwala)/menu/withdraw";
import MenuPublications from "../../app/(messwala)/menu/publications";
import MenuPublication from "../../app/(messwala)/menu/publication";
import MenuHistory from "../../app/(messwala)/menu/history";
import KitchenAssistant from "../../app/(kitchen)/kitchen-assistant";
import SignUp from "../../app/(auth)/sign-up";
import ForgotPassword from "../../app/(auth)/forgot-password";
import NewMess from "../../app/new-mess";
import StaffRouteLayout from "../../app/(messwala)/staff/_layout";
import StaffRoute from "../../app/(messwala)/staff/index";
import ReportsRouteLayout from "../../app/(messwala)/reports/_layout";
import ReportsRoute from "../../app/(messwala)/reports/index";
import AnalyticsRouteLayout from "../../app/(messwala)/analytics/_layout";
import AnalyticsRoute from "../../app/(messwala)/analytics/index";
import ActivityRouteLayout from "../../app/(messwala)/activity/_layout";
import ActivityRoute from "../../app/(messwala)/activity/index";
import AssistantRouteLayout from "../../app/(messwala)/assistant/_layout";
import AssistantRoute from "../../app/(messwala)/assistant/index";

/** Every route of the app, for expo-router's renderRouter. */
export const tree = {
  _layout: RootLayout,
  index: Index,
  "(messwala)/students/joining": StudentsJoining,
  "(messwala)/students/import": StudentsImport,
  "(messwala)/menu/share": MenuShare,
  "(messwala)/menu/withdraw": MenuWithdraw,
  "(messwala)/menu/publications": MenuPublications,
  "(messwala)/menu/publication": MenuPublication,
  "(messwala)/menu/history": MenuHistory,
  "(kitchen)/kitchen-assistant": KitchenAssistant,
  "(auth)/sign-up": SignUp,
  "(auth)/forgot-password": ForgotPassword,
  "new-mess": NewMess,
  "(messwala)/staff/_layout": StaffRouteLayout,
  "(messwala)/staff/index": StaffRoute,
  "(messwala)/reports/_layout": ReportsRouteLayout,
  "(messwala)/reports/index": ReportsRoute,
  "(messwala)/analytics/_layout": AnalyticsRouteLayout,
  "(messwala)/analytics/index": AnalyticsRoute,
  "(messwala)/activity/_layout": ActivityRouteLayout,
  "(messwala)/activity/index": ActivityRoute,
  "(messwala)/assistant/_layout": AssistantRouteLayout,
  "(messwala)/assistant/index": AssistantRoute,
  unsupported: Unsupported,
  "(auth)/_layout": AuthLayout,
  "(auth)/login": Login,
  "(auth)/student-login": StudentLogin,
  "(student)/_layout": StudentLayout,
  "(student)/student-home": StudentHome,
  "(student)/student-menu": StudentMenu,
  "(student)/student-bill": StudentBill,
  "(student)/student-pass": StudentPass,
  "(student)/student-delivery": StudentDelivery,
  "(student)/student-attendance": StudentAttendance,
  "(student)/student-address": StudentAddress,
  "(partner)/_layout": PartnerLayout,
  "(partner)/trips": PartnerTrips,
  "(partner)/trip/[tripId]": PartnerTrip,
  "(kitchen)/_layout": KitchenLayout,
  "(kitchen)/kitchen-today": KitchenToday,
  "(kitchen)/kitchen-notifications": KitchenNotifications,
  "(kitchen)/kitchen-collect": KitchenCollect,
  "(kitchen)/kitchen-shortage": KitchenShortage,
  "(messwala)/shortages/_layout": ShortagesLayout,
  "(messwala)/shortages/index": ShortagesIndex,
  "(kitchen)/kitchen-menu": KitchenMenu,
  "(kitchen)/kitchen-me": KitchenMe,
  "(messwala)/_layout": MesswalaLayout,
  "(messwala)/today": Today,
  "(messwala)/more/_layout": MoreLayout,
  "(messwala)/more/index": More,
  "(messwala)/more/account": MoreAccount,
  "(messwala)/more/about": MoreAbout,
  "(messwala)/students/_layout": StudentsLayout,
  "(messwala)/students/index": Students,
  "(messwala)/students/[studentId]": StudentDetail,
  "(messwala)/guests/_layout": GuestsLayout,
  "(messwala)/guests/index": GuestsIndex,
  "(messwala)/guests/[guestId]": GuestDetail,
  "(messwala)/guests/prices": GuestPrices,
  "(messwala)/guests/revenue": GuestRevenue,
  "(messwala)/collections/_layout": CollectionsLayout,
  "(messwala)/collections/index": CollectionsIndex,
  "(messwala)/menu/edit": MenuEdit,
  "(messwala)/menu/meal-types": MenuMealTypes,
  "(messwala)/menu/templates": MenuTemplates,
  "(messwala)/menu/template": MenuTemplate,
  "(messwala)/menu/_layout": MenuLayout,
  "(messwala)/menu/index": MenuIndex,
  "(messwala)/deliveries/_layout": DeliveriesLayout,
  "(messwala)/deliveries/index": DeliveriesIndex,
  "(messwala)/deliveries/[tripId]": DeliveryTrip,
  "(messwala)/notify/_layout": NotifyLayout,
  "(messwala)/notify/index": NotifyIndex,
  "(messwala)/meal-requests/_layout": MealRequestsLayout,
  "(messwala)/meal-requests/index": MealRequestsIndex,
  "(messwala)/closures/_layout": ClosuresLayout,
  "(messwala)/closures/index": ClosuresIndex,
  "(messwala)/notifications/_layout": NotificationsLayout,
  "(messwala)/notifications/index": NotificationsIndex,
  "(messwala)/expenses/_layout": ExpensesLayout,
  "(messwala)/expenses/index": ExpensesIndex,
  "(messwala)/expenses/[expenseId]": ExpenseDetail,
  "(messwala)/fees/_layout": FeesLayout,
  "(messwala)/fees/index": FeesIndex,
  "(messwala)/billing/plans": BillingPlans,
  "(messwala)/billing/plan/[planId]": BillingPlanDetail,
  "(messwala)/billing/items": BillingItems,
  "(messwala)/billing/policy": BillingPolicy,
  "(messwala)/billing/subscriptions": BillingSubscriptions,
  "(messwala)/billing/adjustments": BillingAdjustments,
  "(messwala)/billing/aaharvatika-fee": BillingPlatformFee,
  "(messwala)/inbox/_layout": InboxLayout,
  "(messwala)/inbox/index": InboxIndex,
  "(messwala)/whatsapp/_layout": WhatsAppLayout,
  "(messwala)/whatsapp/index": WhatsAppIndex,
  "(messwala)/attendance/_layout": AttendanceLayout,
  "(messwala)/attendance/index": Attendance,
  "(messwala)/inventory/_layout": InventoryLayout,
  "(messwala)/inventory/index": Inventory,
  "(messwala)/inventory/[itemId]": InventoryItem,
  "(messwala)/billing/_layout": BillingLayout,
  "(messwala)/billing/index": Billing,
  "(messwala)/billing/account/[memberId]": Account,
  "(messwala)/billing/cycles/index": Cycles,
  "(messwala)/billing/cycles/[cycleId]": Cycle,
  "(messwala)/billing/statement/[statementId]": Statement,
};
