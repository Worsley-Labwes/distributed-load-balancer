import type { Backend } from "../balancer/types.js";

export interface AllowList {
  hosts: string[];
  minPort: number;
  maxPort: number;
}

export class RegistryError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export class BackendRegistry {
  // Both arrays are changed in place, so whoever holds them sees every change
  readonly all: Backend[] = [];
  readonly routable: Backend[] = []; // enabled backends only
  private disabled = new Set<string>();

  constructor(
    initial: readonly Backend[],
    private readonly allow: AllowList,
  ) {
    this.all.push(...initial.map((backend) => ({ ...backend })));
    this.refresh();
  }

  isEnabled(id: string): boolean {
    return !this.disabled.has(id);
  }

  add(input: { id?: unknown; url?: unknown; weight?: unknown }): Backend {
    const { id } = input;
    if (typeof id !== "string" || !/^[a-z0-9-]{1,40}$/i.test(id)) {
      throw new RegistryError(400, "id must be 1-40 letters, numbers or dashes");
    }
    const backend = { id, url: this.parseUrl(input.url), weight: parseWeight(input.weight ?? 1) };

    if (this.all.some((b) => b.id === id || b.url.href === backend.url.href)) {
      throw new RegistryError(409, "A backend with that id or url already exists");
    }
    this.all.push(backend);
    this.refresh();
    return backend;
  }

  update(id: string, changes: { weight?: unknown; enabled?: unknown }): Backend {
    const backend = this.find(id);
    const { weight, enabled } = changes;
    if (enabled !== undefined && typeof enabled !== "boolean") {
      throw new RegistryError(400, "enabled must be true or false");
    }
    if (weight !== undefined) backend.weight = parseWeight(weight);
    if (enabled === true) this.disabled.delete(id);
    if (enabled === false) this.disabled.add(id);
    this.refresh();
    return backend;
  }

  // New requests stop at once; requests already in progress are left to finish
  remove(id: string): void {
    this.all.splice(this.all.indexOf(this.find(id)), 1);
    this.disabled.delete(id);
    this.refresh();
  }

  private find(id: string): Backend {
    const backend = this.all.find((b) => b.id === id);
    if (!backend) throw new RegistryError(404, "No such backend");
    return backend;
  }

  private refresh(): void {
    this.routable.length = 0;
    this.routable.push(...this.all.filter((b) => this.isEnabled(b.id)));
  }

  // Allow list: stops the admin API being used to reach other systems (SSRF)
  private parseUrl(value: unknown): URL {
    let url: URL;
    try {
      url = new URL(String(value));
    } catch {
      throw new RegistryError(400, "url is not valid");
    }
    const port = Number(url.port || 80);
    const plain =
      url.protocol === "http:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash;

    if (!plain) throw new RegistryError(400, "url must look like http://host:port");
    if (!this.allow.hosts.includes(url.hostname)) {
      throw new RegistryError(400, "That host is not on the allow list");
    }
    if (port < this.allow.minPort || port > this.allow.maxPort) {
      throw new RegistryError(400, "That port is not on the allow list");
    }
    return url;
  }
}

function parseWeight(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new RegistryError(400, "weight must be a whole number from 1 to 100");
  }
  return value;
}