# REST API

Other systems can read and change the inventory at `{APP_BASE_URL}/api/v1`. The
full list of endpoints is at `{APP_BASE_URL}/api/v1/openapi.json`.

## Keys

Create a key in the Console under Settings, API keys, and send it with each
request as `Authorization: Bearer <key>`. A key can do no more than its creator
can, and stops working if that person is suspended. Choose one organization and
only the permissions the other system needs. To keep device names in sync, that
is **View devices** and **Update devices**.

`Update devices` also covers changing assets. Hardware models need **Manage
organization**.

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
| `GET /device-models?organizationId={id}` | Lists hardware models       |
| `POST /device-models`                    | Adds a hardware model       |
| `PATCH /device-models/{id}`              | Changes the fields you send |

`POST /assets` updates the existing asset if its tag or serial is already in
use. Costs are text with up to two decimals, such as `"499.00"`.

## Limits

A key can make 120 requests at once and two a second after that. Each address
can make 30 at once and then one every four seconds, so send names together
instead of one request per device. A `429` answer means to wait and try again.
