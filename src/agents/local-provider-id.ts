/**
 * Provider ids served on this machine, by name: the engines' own ids
 * (`ollama`, `llamacpp`, `strata`, `basalt`, …) and the suffixed ids the
 * Local Models hub and serve kit write (`llamacpp-qwen4`, `strata-qwen4`,
 * `basalt-qwen4`, `ollama-gpu`). Hosted variants (`ollama-cloud`) are not local.
 * A custom-named provider on a loopback baseUrl is local too: see
 * `isLocalModelRef` (cli-routing) / `isLocalModelTurn`, which check the URL.
 */
export const LOCAL_ENGINE_PROVIDER_RE =
  /^(?:ollama|vllm|lmstudio|lm-studio|llamacpp|llama-cpp|strata|basalt)(?:[-_.](?!cloud(?:[-_.]|$))[a-z0-9_.-]*)?$/i;

export function isLocalProviderId(provider: string | undefined | null): boolean {
  return Boolean(provider && LOCAL_ENGINE_PROVIDER_RE.test(provider.trim()));
}

/** `provider/model` ref on a local engine provider id. */
export function isLocalProviderRef(ref: string | undefined | null): boolean {
  if (!ref) return false;
  const slash = ref.indexOf("/");
  return slash > 0 && isLocalProviderId(ref.slice(0, slash));
}
