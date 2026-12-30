-- SKIP and CUSTOMIZE become known inbound commands (plain keywords, no AI needed). Widening one CHECK only: every row
-- that is valid today stays valid. No data changes.
--
-- Pre-migration check:  SELECT command, count(*) FROM whatsapp_inbound GROUP BY 1;   -- note it
-- Post-migration check: the same query: identical.
-- Rollback: restore the list from 20270107090000_whatsapp_delivery_partner, once no row uses SKIP or CUSTOMIZE.

ALTER TABLE "whatsapp_inbound" DROP CONSTRAINT "whatsapp_inbound_command_chk";
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_command_chk"
  CHECK ("command" IN ('JOIN', 'STOP', 'PASS', 'MENU', 'TIMINGS', 'DUES', 'PLAN', 'COLLECTED', 'CLOSURES', 'WEEK', 'HELP', 'OTHER', 'LOGIN',
                       'LINK', 'UNLINK', 'O_MESS', 'O_HELP', 'O_TODAY', 'O_ATTEND', 'O_REVENUE', 'O_DUES', 'O_STUDENT', 'O_MENU', 'O_STOCK', 'O_OTHER',
                       'O_SHORTAGES', 'O_AUTH', 'O_DISMISS', 'O_USED', 'O_YES', 'O_NO', 'VERIFY', 'S_PRESENT', 'S_CHECKOUT', 'S_ATTEND', 'S_HELP', 'S_OTHER',
                       'S_LOW', 'S_FOOD', 'S_REPORTS', 'YES', 'NO', 'PAYMENTS',
                       'D_TRIPS', 'D_START', 'D_DELIVERED', 'D_END', 'D_DELAY', 'D_HELP',
                       'SKIP', 'CUSTOMIZE')
         AND length("outcome") > 0);
