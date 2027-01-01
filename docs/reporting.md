# Reports

The Console **Reports** page summarizes uptime, remote sessions, alerts, and
access for a chosen period and organization or site. Operators can download a
spreadsheet or email a report on a weekly or monthly schedule.

## Uptime

The worker `rollup-uptime` job rebuilds the last two UTC days from tunnel
samples into `device_uptime_daily`. Online time carries the last known state
across gaps. The current day is counted only up to now.

Daily rows older than 365 days are removed with history retention.

## Alert times

MTTA is the average time from first seen to acknowledge. MTTR is the average
time from first seen to resolve. Alerts without those timestamps are omitted
from the average.

## Scheduled email

Organization administrators can send a report to an existing email
notification channel. Delivery uses the same mail settings as invitations and
alerts (`MAIL_FROM` with Resend or SMTP). PDF layouts are not included.

## Replacement plan

The **Replacement plan** tab adds up what it will cost to replace assets each
year. An asset is due on its own retirement date (or purchase date plus the
retire-after period), or when the maker stops supporting its model, whichever
comes first. Costs, yearly running costs and dates set on a device model apply
to every asset of that model unless the asset has its own.

A folder's price covers the assets inside it. When a cabinet is a folder with
its own price, the parts in it add nothing to the budget unless one falls due in
an earlier year than the cabinet. Parts in a folder without a price, such as a
rack, are added one by one. **Installed value** and the risk register follow the
same rule, and yearly running costs are always added for every asset.

## Risk register

**Risk register** (`/risks`) is for organization administrators. Each risk
works out:

- Asset value (AV): the average cost of an asset in scope, the total for
  everything in scope, or an amount entered by hand.
- Exposure factor (EF): the share of that value one event destroys.
- Single loss expectancy (SLE) = AV x EF.
- Annual rate of occurrence (ARO) = events / years, counted across the scope.
- Annual loss expectancy (ALE) = SLE x ARO.

There are no built-in rates. Every estimate needs a source, and a risk with a
missing input shows as incomplete and stays out of the total. Assets without a
cost are counted and left out of the asset value. A part is left out when its
folder is in scope and has a price. A risk limited to the part's own model still
values the part. Risks can be tagged with a
NIST CSF 2.0 category, and the CSV download puts each figure beside its source.

Figures are worked out when the page loads, so they follow changes to asset
costs. Download the CSV to keep a dated copy for a report.
