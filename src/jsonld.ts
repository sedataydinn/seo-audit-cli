export type JsonBlock = {
  state: "OBSERVED" | "MALFORMED" | "STRUCTURE_REVIEW" | "LIMITED";
  types: string[];
  contexts: string[];
  sample: string;
  reason: string;
};
/** Syntax and a deliberately small structural inspection, never JSON-LD expansion or execution. */
export function inspectJsonLd(raw: string): JsonBlock {
  const result: JsonBlock = {
    state: "OBSERVED",
    types: [],
    contexts: [],
    sample: raw.slice(0, 500),
    reason: "Syntax inspected; not rich-result validation",
  };
  if (Buffer.byteLength(raw) > 16384)
    return { ...result, state: "LIMITED", reason: "Input size limit" };
  let depth = 0,
    quoted = false,
    escaped = false;
  for (const char of raw) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{" || char === "[") {
      if (++depth > 16)
        return { ...result, state: "LIMITED", reason: "Nesting limit" };
    } else if (char === "}" || char === "]") depth--;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ...result, state: "MALFORMED", reason: "Invalid JSON syntax" };
  }
  const object = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  if (!object(value) && !Array.isArray(value))
    return {
      ...result,
      state: "STRUCTURE_REVIEW",
      reason: "Expected object or array",
    };
  if (Array.isArray(value) && value.some((item) => !object(item)))
    result.state = "STRUCTURE_REVIEW";
  const queue: unknown[] = [value];
  let visited = 0;
  while (queue.length) {
    if (++visited > 256)
      return { ...result, state: "LIMITED", reason: "Node inspection limit" };
    const node = queue.pop();
    if (Array.isArray(node)) {
      if (node.length > 128)
        return { ...result, state: "LIMITED", reason: "Array limit" };
      for (const item of node)
        if (object(item) || Array.isArray(item)) queue.push(item);
      continue;
    }
    if (!object(node)) continue;
    if ("@type" in node) {
      const types = Array.isArray(node["@type"])
        ? node["@type"]
        : [node["@type"]];
      if (types.some((t) => typeof t !== "string" || !t.trim()))
        result.state = "STRUCTURE_REVIEW";
      for (const type of types)
        if (typeof type === "string" && result.types.length < 20)
          result.types.push(type.slice(0, 160));
    }
    if ("@context" in node) {
      const ctx = node["@context"];
      const valid = (c: unknown) =>
        c === null || typeof c === "string" || object(c);
      if (!(Array.isArray(ctx) ? ctx.every(valid) : valid(ctx)))
        result.state = "STRUCTURE_REVIEW";
      if (result.contexts.length < 20)
        result.contexts.push(
          typeof ctx === "string"
            ? ctx.slice(0, 160)
            : ctx === null
              ? "null"
              : Array.isArray(ctx)
                ? "Context array (not resolved)"
                : "Inline context (not resolved)",
        );
    }
    if (
      "@graph" in node &&
      !object(node["@graph"]) &&
      !Array.isArray(node["@graph"])
    )
      result.state = "STRUCTURE_REVIEW";
    if (
      Array.isArray(node["@graph"]) &&
      node["@graph"].some((item) => !object(item))
    )
      result.state = "STRUCTURE_REVIEW";
    for (const [key, child] of Object.entries(node))
      if (key !== "@context" && (object(child) || Array.isArray(child)))
        queue.push(child);
  }
  if (result.state === "STRUCTURE_REVIEW")
    result.reason = "Review JSON-LD object structure";
  return result;
}
