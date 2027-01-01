# REST API

Other systems can read and change the inventory at `{APP_BASE_URL}/api/v1`. The
full list of endpoints is at `{APP_BASE_URL}/api/v1/openapi.json`.

## Keys

Create a key in the Console under Settings, API keys, and send it with each
request as `Authorization: Bearer <key>`. A key can do no more than its creator
can, and stops working if that person is suspended. Choose one organization and
only the permissions the other system needs. To keep device names in sync, that
is **View devices** and **Update devices**.

`Update devices` also covers changing assets. Changing hardware models, and
anything to do with risks, needs **Manage organization**.

## Keep device names in sync

When another system is where people name machines, have it send those names:

```sh
curl -X POST "$APP_BASE_URL/api/v1/devices/names" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"devices": [{"hostname": "aabbcc001122", "name": "Cabinet 1"}]}'
```

`hostname` is the name the machine reports for itself. Case doesn't matter, and
neither do the separators in a network address. Use `deviceId` in its place if
you store the device's id. One request takes up to 500 devices. Add
`"dryRun": true` to see what would change first.

The answer has one result for each entry, in the same order:

| Status      | Meaning                                                        |
| ----------- | -------------------------------------------------------------- |
| `renamed`   | The name changed. `previousName` is the old one                |
| `unchanged` | The device already has this name                               |
| `no_name`   | The name is blank or repeats the hostname, so it was skipped   |
| `not_found` | No active device the key can see has this hostname             |
| `ambiguous` | Several devices report this hostname. Use `deviceId`           |
| `conflict`  | The request has different names for this device; none was used |
| `no_access` | The key can see the device but can't rename it                 |

Send a name when someone changes it, and the whole list once a day to catch
anything that was missed. Sending the same names again changes nothing. Each
rename is in the activity log with the old and new name and the key's id.

The other system wins: a name changed in the Console is replaced the next time
the other system sends a different one. To rename a single device, send
`PATCH /devices/{id}` with `{"displayName": "Cabinet 1"}`.

## Assets and hardware models

| Request                                  | Does                        |
| ---------------------------------------- | --------------------------- |
| `GET /assets`, `GET /assets/{id}`        | Lists or reads assets       |
| `POST /assets`                           | Adds an asset               |
| `PATCH /assets/{id}`                     | Changes the fields you send |
| `POST /assets/bulk`                      | Sets values on many assets  |
| `GET /device-models?organizationId={id}` | Lists hardware models       |
| `POST /device-models`                    | Adds a hardware model       |
| `PATCH /device-models/{id}`              | Changes the fields you send |

`POST /assets` updates the existing asset if its tag or serial is already in
use. Costs are text with up to two decimals, such as `"499.00"`.

`annualCost` is the yearly running cost. Set it on the model, and on an asset
only where it differs. `endOfSupportOn` on a model is when its maker stops
supporting it.

`POST /assets/bulk` takes `ids` (up to 500, all in one organization) and the
fields to set, such as `{"ids": ["..."], "purchaseDate": "2026-05-01"}`. It
changes all of them or none.

## Risks

| Request                          | Does                                      |
| -------------------------------- | ----------------------------------------- |
| `GET /risks?organizationId={id}` | Lists risks with their figures and totals |
| `GET /risks/{id}`                | Reads one risk                            |
| `POST /risks`                    | Adds a risk                               |
| `PATCH /risks/{id}`              | Changes the fields you send               |

The figures (AV, SLE, ARO and ALE) are worked out as described under
[Risk register](reporting.md#risk-register). If an input is missing, the figures
that depend on it are `null` and `figures.missing` names what is needed.

Send each estimate with its source, one of `history`, `vendor`, `published` or
`judgement`: `exposureFactorPercent` with `exposureFactorSource`, and
`eventCount` and `eventYears` with `eventSource`. An asset value entered by hand
needs `manualValueNote`, and figures after treatment need `treatedNote`.
Changing an estimate needs its source again, because the old one explained the
old figure. Risks can't be deleted here. Set `status` to `closed`, or delete
them in the Console.

## Limits

A key can make 120 requests at once and two a second after that. Each address
can make 30 at once and then one every four seconds, so send names together
instead of one request per device. A `429` answer means to wait and try again.
