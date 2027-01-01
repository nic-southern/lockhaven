import {
  csfCategories,
  estimateSources,
  riskLossUnits,
  riskResponses,
  riskStatuses,
  riskValueBases,
} from "@nms/shared"

const nullableString = { type: ["string", "null"] } as const
const nullableDate = { type: ["string", "null"], format: "date" } as const
const nullableCost = {
  type: ["string", "null"],
  description: "Amount with up to two decimals, such as 499.00",
} as const
const nullableMonths = { type: ["integer", "null"], minimum: 1 } as const

const assetProperties = {
  tag: { type: "string", maxLength: 80 },
  siteId: { type: ["string", "null"], format: "uuid" },
  deviceModelId: { type: ["string", "null"], format: "uuid" },
  vendor: nullableString,
  model: nullableString,
  serial: nullableString,
  hostname: nullableString,
  status: {
    enum: ["stock", "in_service", "maintenance", "retired", "disposed"],
  },
  purchaseDate: nullableDate,
  purchaseCost: nullableCost,
  annualCost: nullableCost,
  warrantyExpiresOn: nullableDate,
  retireAfterMonths: nullableMonths,
  retireOn: nullableDate,
  notes: nullableString,
} as const

const deviceModelProperties = {
  name: { type: "string", maxLength: 80 },
  manufacturer: nullableString,
  model: { type: "string", maxLength: 120 },
  purchaseCost: nullableCost,
  replacementCost: nullableCost,
  annualCost: nullableCost,
  endOfSupportOn: nullableDate,
  defaultPurchaseDate: nullableDate,
  retireAfterMonths: nullableMonths,
  notes: nullableString,
} as const

const nullableUuid = { type: ["string", "null"], format: "uuid" } as const
const nullableNumber = { type: ["number", "null"], minimum: 0 } as const
const nullableSource = {
  enum: [...estimateSources, null],
  description: "Where the estimate came from. Required with the estimate",
} as const

const riskProperties = {
  title: { type: "string", maxLength: 160 },
  description: nullableString,
  csfCategory: { enum: [...csfCategories.map(({ id }) => id), null] },
  status: { enum: riskStatuses },
  owner: nullableString,
  reviewOn: nullableDate,
  valueBasis: { enum: riskValueBases },
  siteId: nullableUuid,
  deviceModelId: nullableUuid,
  lossUnit: { enum: riskLossUnits },
  manualValue: nullableCost,
  manualValueNote: nullableString,
  exposureFactorPercent: { ...nullableNumber, maximum: 100 },
  exposureFactorSource: nullableSource,
  exposureFactorNote: nullableString,
  eventCount: nullableNumber,
  eventYears: nullableNumber,
  eventSource: nullableSource,
  eventNote: nullableString,
  response: { enum: [...riskResponses, null] },
  treatmentPlan: nullableString,
  treatmentAnnualCost: nullableCost,
  treatedExposureFactorPercent: { ...nullableNumber, maximum: 100 },
  treatedEventCount: nullableNumber,
  treatedEventYears: nullableNumber,
  treatedNote: nullableString,
} as const

const organizationId = { type: "string", format: "uuid" } as const

export const restV1OpenApi = {
  openapi: "3.1.0",
  info: {
    title: "Keyonloan Hub",
    version: "1.0.0",
    description:
      "Programmatic access to devices, assets, enrollment, alerts, sessions, and activity.",
  },
  servers: [{ url: "/api/v1" }],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
      },
    },
    parameters: {
      limit: {
        name: "limit",
        in: "query",
        schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
      cursor: {
        name: "cursor",
        in: "query",
        schema: { type: "string" },
      },
      search: {
        name: "search",
        in: "query",
        schema: { type: "string" },
      },
    },
  },
  paths: {
    "/devices": {
      get: {
        summary: "List devices",
        parameters: [
          { $ref: "#/components/parameters/limit" },
          { $ref: "#/components/parameters/cursor" },
          { $ref: "#/components/parameters/search" },
        ],
        responses: { "200": { description: "Paged device list" } },
      },
    },
    "/devices/{id}": {
      get: {
        summary: "Get a device",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": { description: "Device" },
          "404": { description: "Not found" },
        },
      },
      patch: {
        summary: "Rename a device",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["displayName"],
                additionalProperties: false,
                properties: { displayName: { type: "string", maxLength: 120 } },
              },
            },
          },
        },
        responses: {
          "200": { description: "Device" },
          "404": { description: "Not found" },
        },
      },
    },
    "/devices/names": {
      post: {
        summary: "Set the names of several devices",
        description:
          "Matches each entry to a device by hostname or deviceId. Blank names, and names that repeat the hostname, are skipped. Safe to send again.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["devices"],
                properties: {
                  dryRun: { type: "boolean", default: false },
                  devices: {
                    type: "array",
                    minItems: 1,
                    maxItems: 500,
                    items: {
                      type: "object",
                      required: ["name"],
                      properties: {
                        hostname: { type: "string", maxLength: 253 },
                        deviceId: { type: "string", format: "uuid" },
                        name: { type: ["string", "null"], maxLength: 120 },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "What happened to each entry" },
          "400": { description: "The request is not valid" },
        },
      },
    },
    "/sites": {
      get: {
        summary: "List sites",
        responses: { "200": { description: "Site list" } },
      },
    },
    "/enrollment-tokens": {
      get: {
        summary: "List enrollment tokens",
        responses: { "200": { description: "Token list" } },
      },
      post: {
        summary: "Create an enrollment token",
        responses: {
          "201": { description: "Token created; secret shown once" },
        },
      },
    },
    "/alerts": {
      get: {
        summary: "List alerts",
        parameters: [
          { $ref: "#/components/parameters/limit" },
          { $ref: "#/components/parameters/cursor" },
        ],
        responses: { "200": { description: "Paged alert list" } },
      },
    },
    "/alerts/{id}/ack": {
      post: {
        summary: "Acknowledge an alert",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: { "200": { description: "Alert acknowledged" } },
      },
    },
    "/alerts/{id}/resolve": {
      post: {
        summary: "Resolve an alert",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: { "200": { description: "Alert resolved" } },
      },
    },
    "/sessions": {
      get: {
        summary: "List remote sessions",
        parameters: [
          { $ref: "#/components/parameters/limit" },
          { $ref: "#/components/parameters/cursor" },
        ],
        responses: { "200": { description: "Paged session list" } },
      },
    },
    "/activity": {
      get: {
        summary: "List activity",
        parameters: [
          { $ref: "#/components/parameters/limit" },
          { $ref: "#/components/parameters/cursor" },
        ],
        responses: { "200": { description: "Paged activity list" } },
      },
    },
    "/assets": {
      get: {
        summary: "List assets",
        parameters: [
          { $ref: "#/components/parameters/limit" },
          { $ref: "#/components/parameters/cursor" },
          { $ref: "#/components/parameters/search" },
        ],
        responses: { "200": { description: "Paged asset list" } },
      },
      post: {
        summary: "Create an asset",
        description:
          "If an asset with this tag or serial exists, it is updated instead.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["organizationId", "tag"],
                properties: { organizationId, ...assetProperties },
              },
            },
          },
        },
        responses: { "200": { description: "Asset" } },
      },
    },
    "/assets/{id}": {
      get: {
        summary: "Get an asset",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": { description: "Asset" },
          "404": { description: "Not found" },
        },
      },
      patch: {
        summary: "Update an asset",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", properties: assetProperties },
            },
          },
        },
        responses: {
          "200": { description: "Asset" },
          "404": { description: "Not found" },
        },
      },
    },
    "/assets/bulk": {
      post: {
        summary: "Set the same values on several assets",
        description:
          "Changes every asset listed or none. Fields left out stay as they are.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["ids"],
                properties: {
                  ids: {
                    type: "array",
                    minItems: 1,
                    maxItems: 500,
                    items: { type: "string", format: "uuid" },
                  },
                  deviceModelId: assetProperties.deviceModelId,
                  status: assetProperties.status,
                  purchaseDate: nullableDate,
                  purchaseCost: nullableCost,
                  annualCost: nullableCost,
                  warrantyExpiresOn: nullableDate,
                  retireAfterMonths: nullableMonths,
                  retireOn: nullableDate,
                },
              },
            },
          },
        },
        responses: { "200": { description: "How many assets changed" } },
      },
    },
    "/risks": {
      get: {
        summary: "List risks with their worked-out figures",
        parameters: [
          {
            name: "organizationId",
            in: "query",
            required: true,
            schema: organizationId,
          },
        ],
        responses: { "200": { description: "Risks and totals" } },
      },
      post: {
        summary: "Create a risk",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["organizationId", "title"],
                properties: { organizationId, ...riskProperties },
              },
            },
          },
        },
        responses: { "201": { description: "Risk" } },
      },
    },
    "/risks/{id}": {
      get: {
        summary: "Get a risk",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": { description: "Risk" },
          "404": { description: "Not found" },
        },
      },
      patch: {
        summary: "Update a risk",
        description:
          "Changes the fields you send. A new estimate needs its source in the same request.",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", properties: riskProperties },
            },
          },
        },
        responses: {
          "200": { description: "Risk" },
          "404": { description: "Not found" },
        },
      },
    },
    "/device-models": {
      get: {
        summary: "List hardware models",
        parameters: [
          {
            name: "organizationId",
            in: "query",
            required: true,
            schema: organizationId,
          },
        ],
        responses: { "200": { description: "Model list" } },
      },
      post: {
        summary: "Create a hardware model",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["organizationId", "name", "model"],
                properties: { organizationId, ...deviceModelProperties },
              },
            },
          },
        },
        responses: { "201": { description: "Model" } },
      },
    },
    "/device-models/{id}": {
      patch: {
        summary: "Update a hardware model",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", properties: deviceModelProperties },
            },
          },
        },
        responses: {
          "200": { description: "Model" },
          "404": { description: "Not found" },
        },
      },
    },
    "/openapi.json": {
      get: {
        summary: "OpenAPI document",
        security: [],
        responses: { "200": { description: "OpenAPI document" } },
      },
    },
  },
} as const
