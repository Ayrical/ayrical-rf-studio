import { z } from "zod";
import { API_VERSION } from "./constants.js";
import { apiErrorEnvelopeSchema } from "./errors.js";
import { ROUTES, type Route } from "./routes.js";

type JsonObject = Record<string, unknown>;

function jsonSchema(schema: z.ZodType): JsonObject {
  const generated = z.toJSONSchema(schema, { unrepresentable: "any" }) as JsonObject;
  const { $schema: _, ...withoutDialect } = generated;
  return withoutDialect;
}

function schemaParameters(schema: z.ZodType, location: "path" | "query"): JsonObject[] {
  const generated = jsonSchema(schema);
  const properties = (generated.properties ?? {}) as Record<string, JsonObject>;
  const required = new Set((generated.required ?? []) as string[]);
  return Object.entries(properties).map(([name, propertySchema]) => ({
    name,
    in: location,
    required: location === "path" || required.has(name),
    schema: propertySchema,
  }));
}

function isPublic(route: Route): boolean {
  return "public" in route && route.public === true;
}

function successStatus(route: Route): string {
  if (route.id === "updateSyncClient") return "204";
  if (
    route.id === "createProject" ||
    route.id === "bootstrap" ||
    route.id === "createInvitation" ||
    route.id === "signUpWithInvitation"
  ) {
    return "201";
  }
  return "200";
}

function successResponse(route: Route): JsonObject {
  if (route.id === "updateSyncClient" || route.id === "headProjectBlob") {
    return { description: "Success with no response body." };
  }
  if (route.id === "getProjectBlob") {
    return {
      description: "Blob bytes.",
      content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    };
  }
  return {
    description: "Successful response.",
    content: { "application/json": { schema: jsonSchema(route.response) } },
  };
}

function operationFor(route: Route): JsonObject {
  const parameters = [
    ...schemaParameters(route.params, "path"),
    ...(route.query === undefined ? [] : schemaParameters(route.query, "query")),
  ];

  if (!isPublic(route))
    parameters.push({
      name: "X-RFStudio-Expected-User",
      in: "header",
      required: false,
      description:
        "Optional account precondition. A mismatch with the authenticated user returns 403; this never supplies authentication.",
      schema: { type: "string", minLength: 1 },
    });
  if (route.id === "getProjectBlob" || route.id === "headProjectBlob")
    parameters.push({
      name: "If-Match",
      in: "header",
      required: false,
      description: "Strong quoted SHA-256 ETag (or *). A mismatch returns an empty 412 response.",
      schema: { type: "string" },
    });
  if (route.id === "getProjectBlob")
    parameters.push(
      {
        name: "Range",
        in: "header",
        required: false,
        description:
          "One byte range (closed, open-ended or suffix). Unsupported byte ranges return 416; unknown units are ignored.",
        schema: { type: "string" },
      },
      {
        name: "If-Range",
        in: "header",
        required: false,
        description:
          "The strong ETag must match to serve a range; otherwise the full object is returned.",
        schema: { type: "string" },
      },
    );

  if (route.id === "putProjectBlob") {
    parameters.push(
      {
        name: "Content-Type",
        in: "header",
        required: true,
        schema: { type: "string", minLength: 1 },
      },
      {
        name: "Content-Length",
        in: "header",
        required: true,
        schema: { type: "integer", minimum: 0 },
      },
    );
  }

  const operation: JsonObject = {
    operationId: route.id,
    parameters,
    responses: {
      [successStatus(route)]: successResponse(route),
      ...(route.id === "getProjectBlob" || route.id === "headProjectBlob"
        ? {
            "412": { description: "If-Match did not match the immutable blob; no response body." },
          }
        : {}),
      ...(route.id === "getProjectBlob"
        ? {
            "206": {
              ...successResponse(route),
              description:
                "Exact partial blob bytes, with Content-Range, Content-Length and ETag headers.",
            },
            "416": {
              description:
                "Unsupported or unsatisfiable range; Content-Range is bytes */<size>, with no response body.",
            },
          }
        : {}),
      "400": { $ref: "#/components/responses/ApiError" },
      "401": { $ref: "#/components/responses/ApiError" },
      "403": { $ref: "#/components/responses/ApiError" },
      "404": { $ref: "#/components/responses/ApiError" },
      "409": { $ref: "#/components/responses/ApiError" },
      "413": { $ref: "#/components/responses/ApiError" },
      "429": { $ref: "#/components/responses/ApiError" },
    },
    ...(route.minimumRole === undefined ? {} : { "x-rfstudio-minimum-role": route.minimumRole }),
    ...(route.sessionOnly === true ? { "x-rfstudio-session-only": true } : {}),
  };

  if (route.request !== undefined) {
    operation.requestBody = {
      required: true,
      content:
        route.id === "putProjectBlob"
          ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
          : { "application/json": { schema: jsonSchema(route.request) } },
    };
  }

  if (isPublic(route)) operation.security = [];
  return operation;
}

export function createOpenApiDocument(): JsonObject {
  const paths: Record<string, JsonObject> = {};
  for (const route of ROUTES) {
    const pathItem = paths[route.path] ?? {};
    pathItem[route.method.toLowerCase()] = operationFor(route);
    paths[route.path] = pathItem;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Ayrical RF Studio Server API",
      version: API_VERSION,
      description:
        "Public HTTP contract for self-hosted Ayrical RF Studio servers and their clients.",
    },
    paths,
    security: [{ sessionCookie: [] }, { oauthBearer: [] }],
    components: {
      securitySchemes: {
        sessionCookie: { type: "apiKey", in: "cookie", name: "better-auth.session_token" },
        oauthBearer: { type: "http", scheme: "bearer", bearerFormat: "OAuth 2.1 access token" },
      },
      schemas: { ApiErrorEnvelope: jsonSchema(apiErrorEnvelopeSchema) },
      responses: {
        ApiError: {
          description: "API error.",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } },
          },
        },
      },
    },
  };
}

export function serializeOpenApiDocument(): string {
  return `${JSON.stringify(createOpenApiDocument(), null, 2)}\n`;
}
