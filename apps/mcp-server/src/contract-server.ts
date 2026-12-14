import {
  McpServer,
  type RegisteredTool,
  type ToolCallback,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnySchema, ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  McpError,
  type ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod/v4";
import {
  type ConnectionScope,
  type FeatureGroup,
  GENESIS_MUTATING_TOOLS,
  MUTATING_TOOL_EFFECT_FEATURES,
} from "./policy.js";
import { runWithRequestSignal } from "./request-context.js";
import { toolErrorResult } from "./server-support.js";
import {
  featureForTool,
  isPlannerToolName,
  type PlannerToolName,
  protocolOutputSchemaForTool,
  TOOL_INVENTORY,
} from "./tool-contracts.js";
import { ToolUnavailableError, type ToolUnavailableReason } from "./tool-errors.js";

export interface ToolAvailabilityDeclaration {
  /** False when this server build lacks the app-owned adapter required by the tool. */
  supportedByServer?: boolean;
  /** Scenario-management tools are available unscoped and in branch mode, but not strict scope. */
  connectionScope?: "unscoped-or-branch";
  /** Plain-language action used by the read-only operator fix. */
  readWriteAction?: string;
  /** Complete read-only fix for mutations whose remedy is more specific than an action phrase. */
  readOnlyMessage?: string;
  /** True only for tools that remain meaningful before the configured project file exists. */
  availableWhileProjectPending?: boolean;
}

interface DeclaredToolAvailability {
  supportedByServer: boolean;
  connectionScope?: "unscoped-or-branch";
  readWriteAction?: string;
  readOnlyMessage?: string;
  availableWhileProjectPending: boolean;
}

export class PlannerContractMcpServer extends McpServer {
  private readonly toolAvailability = new Map<PlannerToolName, DeclaredToolAvailability>();
  private readonly registeredTools = new Map<PlannerToolName, RegisteredTool>();

  constructor(
    serverInfo: { name: string; version: string },
    options: ConstructorParameters<typeof McpServer>[1],
    private readonly scope: ConnectionScope,
    private projectBound = true,
    private readonly hosted = false,
  ) {
    super(serverInfo, {
      ...options,
      debouncedNotificationMethods: [
        ...new Set([
          ...(options?.debouncedNotificationMethods ?? []),
          "notifications/tools/list_changed",
        ]),
      ],
    });
    this.interceptToolCalls();
  }

  /**
   * The SDK owns validation and dispatch for available tools. This decorates only its public
   * tools/call handler-registration seam, before McpServer installs the handler, so list/schema
   * behavior and normal calls remain SDK-owned while known disabled tools get Ayrical RF Studio's contract.
   */
  private interceptToolCalls(): void {
    const underlyingServer = this.server;
    const setRequestHandler = underlyingServer.setRequestHandler.bind(underlyingServer);
    underlyingServer.setRequestHandler = ((requestSchema, handler) => {
      if ((requestSchema as unknown) !== CallToolRequestSchema) {
        return setRequestHandler(requestSchema, handler);
      }
      const interceptedHandler = async (...args: unknown[]) => {
        const request = args[0] as { params: { name: string } };
        const name = request.params.name;
        if (!isPlannerToolName(name)) {
          throw new McpError(ErrorCode.InvalidParams, `Tool ${name} not found`);
        }
        const declaration = this.toolAvailability.get(name);
        if (declaration === undefined) {
          throw new McpError(
            ErrorCode.InternalError,
            `Known tool '${name}' has no availability declaration`,
          );
        }
        const unavailable = this.unavailability(name, declaration);
        if (unavailable !== undefined) {
          return toolErrorResult(
            new ToolUnavailableError(unavailable.message, unavailable.reasons),
            this.scope,
          );
        }
        return await Reflect.apply(handler, undefined, args);
      };
      return setRequestHandler(requestSchema, interceptedHandler as typeof handler);
    }) as typeof underlyingServer.setRequestHandler;
  }

  override registerTool<
    OutputArgs extends ZodRawShapeCompat | AnySchema,
    InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined,
  >(
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema?: InputArgs;
      outputSchema?: OutputArgs;
      annotations?: ToolAnnotations;
      _meta?: Record<string, unknown>;
      availability?: ToolAvailabilityDeclaration;
    },
    callback: ToolCallback<InputArgs>,
  ): RegisteredTool {
    if (!isPlannerToolName(name)) throw new Error(`Tool '${name}' is missing from TOOL_INVENTORY`);
    if (this.toolAvailability.has(name)) throw new Error(`Tool '${name}' is already declared`);
    const { availability, ...sdkConfig } = config;
    const declaration: DeclaredToolAvailability = {
      supportedByServer: availability?.supportedByServer ?? true,
      ...(availability?.connectionScope === undefined
        ? {}
        : { connectionScope: availability.connectionScope }),
      ...(availability?.readWriteAction === undefined
        ? {}
        : { readWriteAction: availability.readWriteAction }),
      ...(availability?.readOnlyMessage === undefined
        ? {}
        : { readOnlyMessage: availability.readOnlyMessage }),
      availableWhileProjectPending: availability?.availableWhileProjectPending ?? false,
    };
    this.toolAvailability.set(name, declaration);
    const effectFeatures =
      name in MUTATING_TOOL_EFFECT_FEATURES
        ? MUTATING_TOOL_EFFECT_FEATURES[name as keyof typeof MUTATING_TOOL_EFFECT_FEATURES]
        : undefined;
    const hardenedCallback = (async (...args: unknown[]) => {
      try {
        const extra = args.at(-1) as { signal?: AbortSignal } | undefined;
        if (!extra?.signal)
          throw new Error(`Tool '${name}' request omitted its cancellation signal`);
        return await runWithRequestSignal(extra.signal, () =>
          Reflect.apply(callback, undefined, args),
        );
      } catch (error) {
        return toolErrorResult(error, this.scope);
      }
    }) as ToolCallback<InputArgs>;
    const inputSchema =
      config.inputSchema !== undefined &&
      typeof config.inputSchema === "object" &&
      !("_zod" in config.inputSchema)
        ? z.strictObject(config.inputSchema as ZodRawShapeCompat)
        : config.inputSchema;
    const registeredTool = super.registerTool(
      name,
      {
        ...sdkConfig,
        inputSchema: inputSchema as InputArgs,
        outputSchema: protocolOutputSchemaForTool(name),
        _meta: {
          ...config._meta,
          "rfstudio/feature": featureForTool(name),
          ...(effectFeatures === undefined
            ? {}
            : { "rfstudio/effect-features": [...effectFeatures] }),
        },
      },
      hardenedCallback,
    );
    this.registeredTools.set(name, registeredTool);
    if (this.unavailability(name, declaration) !== undefined) registeredTool.disable();
    return registeredTool;
  }

  isProjectBound(): boolean {
    return this.projectBound;
  }

  /** Re-evaluate the existing declarations; SDK enable/disable emits tools/list_changed. */
  markProjectBound(): void {
    if (this.projectBound) return;
    this.projectBound = true;
    for (const [name, declaration] of this.toolAvailability) {
      const registered = this.registeredTools.get(name);
      if (registered === undefined) continue;
      const available = this.unavailability(name, declaration) === undefined;
      if (available && !registered.enabled) registered.enable();
      if (!available && registered.enabled) registered.disable();
    }
  }

  assertCompleteToolInventory(): void {
    const undeclared = TOOL_INVENTORY.filter((name) => !this.toolAvailability.has(name));
    if (undeclared.length > 0) {
      throw new Error(
        `TOOL_INVENTORY tools missing registration declarations: ${undeclared.join(", ")}`,
      );
    }
  }

  private requiredFeatures(name: PlannerToolName): FeatureGroup[] {
    const required = new Set<FeatureGroup>([featureForTool(name)]);
    if (name in MUTATING_TOOL_EFFECT_FEATURES) {
      for (const feature of MUTATING_TOOL_EFFECT_FEATURES[
        name as keyof typeof MUTATING_TOOL_EFFECT_FEATURES
      ]) {
        required.add(feature);
      }
      required.add("history");
    }
    return [...required];
  }

  private unavailability(
    name: PlannerToolName,
    declaration: DeclaredToolAvailability,
  ): { reasons: ToolUnavailableReason[]; message: string } | undefined {
    if (!this.projectBound && !declaration.availableWhileProjectPending) {
      return {
        reasons: [{ kind: "project_not_yet_created" }],
        message:
          "Create the project first with create_project, or point the connection at an existing project file.",
      };
    }
    const reasons: ToolUnavailableReason[] = [];
    const fixes: string[] = [];
    const effectMutation = name in MUTATING_TOOL_EFFECT_FEATURES;
    const mutating = effectMutation || (GENESIS_MUTATING_TOOLS as readonly string[]).includes(name);
    const requiredFeatures = this.requiredFeatures(name);
    if (mutating && this.scope.readOnly) {
      reasons.push({ kind: "read_write_required" });
      fixes.push(
        this.hosted
          ? `This hosted connection is read-only: your organization role does not allow edits. An organization administrator can make you an editor so you can ${declaration.readWriteAction ?? `use ${name}`}.`
          : (declaration.readOnlyMessage ??
              `This connection is read-only. Reconnect without --read-only to ${declaration.readWriteAction ?? `use ${name}`}.`),
      );
    }
    const primaryFeatureMissing = !this.scope.features.has(featureForTool(name));
    const historyMissing = effectMutation && !this.scope.features.has("history");
    // Effect features remain handler-authorized for a visible write. When the registration gate
    // itself is missing its primary feature or history, report every absent effect feature too so
    // one reconnect fixes the complete contract (for example imports,topology,history).
    const missing =
      primaryFeatureMissing || historyMissing
        ? requiredFeatures.filter((feature) => !this.scope.features.has(feature))
        : [];
    if (missing.length > 0) {
      reasons.push({ kind: "missing_feature_groups", missing });
      fixes.push(
        this.hosted
          ? `The hosted server does not enable the ${requiredFeatures.join(",")} capability required by ${name}; use a local rf-studio mcp server with those features when needed.`
          : `Start rf-studio mcp with --features ${requiredFeatures.join(",")} to enable ${name}.`,
      );
    }
    if (!declaration.supportedByServer) {
      reasons.push({ kind: "not_supported_by_server" });
      fixes.push(
        this.hosted
          ? `${name} is unavailable on the hosted server; use the file-backed local rf-studio mcp server instead.`
          : `Run the server through rf-studio mcp to enable ${name}.`,
      );
    }
    if (
      declaration.connectionScope === "unscoped-or-branch" &&
      this.scope.scenarioRef !== undefined
    ) {
      reasons.push({ kind: "out_of_connection_scope" });
      fixes.push(`Reconnect without --scenario-ref to enable ${name}.`);
    }
    return reasons.length === 0 ? undefined : { reasons, message: fixes.join(" ") };
  }
}
