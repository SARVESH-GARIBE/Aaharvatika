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
  "(messwala)/_layout": MesswalaLayout,
  "(messwala)/today": Today,
  "(messwala)/more/_layout": MoreLayout,
  "(messwala)/more/index": More,
  "(messwala)/more/account": MoreAccount,
  "(messwala)/more/about": MoreAbout,
  "(messwala)/students/_layout": StudentsLayout,
  "(messwala)/students/index": Students,
  "(messwala)/students/[studentId]": StudentDetail,
  "(messwala)/billing/_layout": BillingLayout,
  "(messwala)/billing/index": Billing,
  "(messwala)/billing/account/[memberId]": Account,
  "(messwala)/billing/cycles/index": Cycles,
  "(messwala)/billing/cycles/[cycleId]": Cycle,
  "(messwala)/billing/statement/[statementId]": Statement,
};
