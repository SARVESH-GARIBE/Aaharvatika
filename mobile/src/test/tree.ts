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
import StudentImport from "../../app/(messwala)/students/import";
import ExpensesLayout from "../../app/(messwala)/expenses/_layout";
import Expenses from "../../app/(messwala)/expenses/index";
import ExpenseNew from "../../app/(messwala)/expenses/new";
import ExpenseEdit from "../../app/(messwala)/expenses/edit";
import ExpenseScan from "../../app/(messwala)/expenses/scan";
import ExpenseDetail from "../../app/(messwala)/expenses/[expenseId]";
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
import MenuLayout from "../../app/(messwala)/menu/_layout";
import MenuIndex from "../../app/(messwala)/menu/index";
import DeliveriesLayout from "../../app/(messwala)/deliveries/_layout";
import DeliveriesIndex from "../../app/(messwala)/deliveries/index";
import DeliveryTrip from "../../app/(messwala)/deliveries/[tripId]";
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
import TripAlerts from "../../app/(partner)/trip-alerts";
import TripHistory from "../../app/(partner)/trip-history";
import OwnerQrIdx from "../../app/(messwala)/kitchen-qr/index";
import OwnerNotifIdx from "../../app/(messwala)/notifications/index";
import KitchenQr from "../../app/(kitchen)/kitchen-station-qr";
import KitchenAlerts from "../../app/(kitchen)/kitchen-alerts";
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

/** Every route of the app, for expo-router's renderRouter. */
export const tree = {
  _layout: RootLayout,
  index: Index,
  unsupported: Unsupported,
  "(auth)/_layout": AuthLayout,
  "(auth)/login": Login,
  "(partner)/_layout": PartnerLayout,
  "(partner)/trips": PartnerTrips,
  "(partner)/trip/[tripId]": PartnerTrip,
  "(kitchen)/_layout": KitchenLayout,
  "(kitchen)/kitchen-today": KitchenToday,
  "(kitchen)/kitchen-collect": KitchenCollect,
  "(kitchen)/kitchen-shortage": KitchenShortage,
  "(partner)/trip-alerts": TripAlerts,
  "(partner)/trip-history": TripHistory,
  "(messwala)/kitchen-qr/index": OwnerQrIdx,
  "(messwala)/notifications/index": OwnerNotifIdx,
  "(kitchen)/kitchen-station-qr": KitchenQr,
  "(kitchen)/kitchen-alerts": KitchenAlerts,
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
  "(messwala)/students/import": StudentImport,
  "(messwala)/students/[studentId]": StudentDetail,
  "(messwala)/expenses/_layout": ExpensesLayout,
  "(messwala)/expenses/index": Expenses,
  "(messwala)/expenses/new": ExpenseNew,
  "(messwala)/expenses/edit": ExpenseEdit,
  "(messwala)/expenses/scan": ExpenseScan,
  "(messwala)/expenses/[expenseId]": ExpenseDetail,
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
