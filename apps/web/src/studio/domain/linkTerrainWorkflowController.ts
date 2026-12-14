export interface LinkTerrainRequestToken {
  readonly projectId: string;
  readonly scenarioId: string;
  readonly linkId: string;
  readonly cacheKey: string;
  readonly projectRevision: number;
}

export type LinkTerrainOperation = "cache" | "acquire" | "import" | "itm" | "calculation";

export interface LinkTerrainRequest {
  readonly token: LinkTerrainRequestToken;
  readonly activationGeneration: number;
  readonly operation: LinkTerrainOperation;
  readonly operationGeneration: number;
}

function sameToken(left: LinkTerrainRequestToken, right: LinkTerrainRequestToken): boolean {
  return (
    left.projectId === right.projectId &&
    left.scenarioId === right.scenarioId &&
    left.linkId === right.linkId &&
    left.cacheKey === right.cacheKey &&
    left.projectRevision === right.projectRevision
  );
}

export class LinkTerrainWorkflowController {
  #token: LinkTerrainRequestToken | undefined;
  #activationGeneration = 0;
  #operationGenerations = new Map<LinkTerrainOperation, number>();

  activate(token: LinkTerrainRequestToken): void {
    if (this.#token && sameToken(this.#token, token)) return;
    this.#token = token;
    this.#activationGeneration += 1;
    this.#operationGenerations.clear();
  }

  begin(operation: LinkTerrainOperation): LinkTerrainRequest {
    if (!this.#token) throw new Error("A terrain workflow token must be activated first.");
    const operationGeneration = (this.#operationGenerations.get(operation) ?? 0) + 1;
    this.#operationGenerations.set(operation, operationGeneration);
    return {
      token: this.#token,
      activationGeneration: this.#activationGeneration,
      operation,
      operationGeneration,
    };
  }

  isCurrent(request: LinkTerrainRequest): boolean {
    return Boolean(
      this.#token &&
        sameToken(this.#token, request.token) &&
        request.activationGeneration === this.#activationGeneration &&
        request.operationGeneration === this.#operationGenerations.get(request.operation),
    );
  }

  commit(request: LinkTerrainRequest, update: () => void): boolean {
    if (!this.isCurrent(request)) return false;
    update();
    return true;
  }
}
